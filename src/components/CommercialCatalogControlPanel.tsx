"use client";

import React, { useId, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  clearIntentIdempotencyKey,
  getIntentIdempotencyKey,
} from "@/lib/idempotencyClient";
import * as XLSX from "xlsx";
import {
  safeReadWorkbookInBrowser,
  sanitizeClientSpreadsheetMatrix,
} from "@/lib/security/safeXlsxClient";
import {
  AlertTriangle,
  Boxes,
  Check,
  Download,
  EyeOff,
  FileSpreadsheet,
  Layers,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ScanBarcode,
  Send,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Trash2,
  Upload,
} from "lucide-react";
import { fmtNum } from "@/lib/formulas";
import { formatIsoToDmyTime, formatRefreshTimestamp } from "@/lib/uiFormatters";
import { SlideOverDrawer } from "@/components/SlideOverDrawer";
import { ActionOverflowMenu } from "@/components/ActionOverflowMenu";
import { CatalogBulkDeleteModal } from "@/components/CatalogBulkDeleteModal";
import { ItemMediaControl } from "@/components/ItemMediaControl";
import { ItemMediaManager, SkuMediaBatchMatcher } from "@/components/ItemMediaManager";
import { BarcodeControlPanel } from "@/components/barcode/BarcodeControlPanel";
import type { ItemMediaEntry } from "@/lib/itemMediaTypes";
import {
  BulkRowCheckbox,
  BulkTableHeaderCheckbox,
  StickyBulkActionBar,
  useBulkSelection,
} from "@/components/BulkSelectionActionBar";

interface ControlUnitTier {
  id: string;
  unitId: string;
  unitCode?: string | null;
  unitName?: string | null;
  customUnitLabel?: string | null;
  factorToBase: number | string;
  multiplierToBase?: number | string;
  allowBulk?: boolean;
  allowPartial?: boolean;
  bulkUnitPrice?: number | string | null;
  partialUnitPrice?: number | string | null;
  minOrderQty?: number | string;
  stepQty?: number | string;
  unit?: { id: string; code: string; nameAr: string };
}

interface ControlOffer {
  id: string;
  titleAr: string;
  offerType: string;
  saleModeTarget: string;
  clientTier?: string | null;
  discountPct: number | string;
  discountAmount?: number | string;
  specialUnitPrice?: number | string | null;
  buyQty?: number | string | null;
  bonusQty?: number | string | null;
  badgeLabelAr?: string | null;
  isActive: boolean;
}

interface ControlOptionGroup {
  id: string;
  code: string;
  nameAr: string;
  values: Array<{ id: string; valueCode: string; labelAr: string; priceDelta: number | string }>;
}

interface ControlItem {
  id: string;
  sku: string;
  barcode?: string | null;
  nameAr: string;
  nameEn: string;
  brand?: string | null;
  subCategory?: string | null;
  imageUrl?: string | null;
  mediaGallery?: ItemMediaEntry[];
  shortVideoUrl?: string | null;
  videoPosterUrl?: string | null;
  videoDurationSec?: number | null;
  status: string;
  wholesalePrice: number | string;
  retailPrice: number | string;
  minOrderQty: number | string;
  stepQty: number | string;
  minStockAlert: number | string;
  trackBatchOrLot?: boolean;
  trackExpiry?: boolean;
  onHandBaseQty: number;
  reservedBaseQty: number;
  outboundStagedBaseQty: number;
  availableBaseQty: number;
  compoundBreakdown: string;
  hasActiveOffer?: boolean;
  baseUnit?: { id: string; code: string; nameAr: string };
  category?: { id: string; code: string; nameAr: string } | null;
  defaultWarehouse?: { id: string; code: string; nameAr: string } | null;
  conversions?: ControlUnitTier[];
  optionGroups?: ControlOptionGroup[];
  specialOffers?: ControlOffer[];
  balances?: Array<{
    id: string;
    warehouseId: string;
    onHandBaseQty: number | string;
    reservedBaseQty: number | string;
    outboundStagedBaseQty: number | string;
    availableBaseQty: number | string;
    warehouse?: { id: string; nameAr: string };
  }>;
  movements?: Array<{
    id: string;
    movementType: string;
    baseQtyDelta: number | string;
    notes?: string | null;
    createdAt: string;
    warehouse?: { nameAr: string };
  }>;
}

interface PresetDef {
  code: string;
  nameAr: string;
  nameEn: string;
}

interface ImportDiffSummaryView {
  createCount: number;
  updateCount: number;
  conflictCount: number;
  duplicateSkuInFileCount: number;
  duplicateSkuDbCount: number;
  duplicateBarcodeCount: number;
  mediaValidationErrorCount: number;
  otherInvalidCount: number;
  reactivateCount: number;
  unchangedUpdateCount: number;
}

interface ImportChunkProgressView {
  chunked: boolean;
  chunkSize: number;
  totalChunks: number;
  completedChunks: number[];
  completedChunksCount: number;
  processedRows: number;
  totalFileRows: number;
  nextChunkIndex: number | null;
  failedChunkIndex?: number | null;
  lastError?: string | null;
}

interface ImportBatchRecord {
  id: string;
  batchNumber: string;
  fileName: string;
  fileFormat?: string;
  mode?: string;
  status?: string;
  totalRows?: number;
  validRows?: number;
  invalidRows?: number;
  committedItems: number;
  createdByName?: string | null;
  createdAt: string;
  diffSummary?: ImportDiffSummaryView | null;
  chunkProgress?: ImportChunkProgressView | null;
  audit?: {
    actorName?: string | null;
    actorRole?: string | null;
    startedAt?: string | null;
    completedAt?: string | null;
    cleanedUpAt?: string | null;
    cleanedUpByName?: string | null;
    cleanupDeletedCount?: number;
    cleanupRestoredCount?: number;
    cleanupArchivedCount?: number;
    cleanupSkippedCount?: number;
  };
  hasErrors?: boolean;
  canRollback?: boolean;
}

interface ImportPreviewRowView {
  rowNumber: number;
  sku: string;
  nameAr: string;
  diffAction?: "CREATE" | "UPDATE";
  willReactivate?: boolean;
  changedFields?: Array<{ field: string; before: unknown; after: unknown }>;
  bulkUnitPrice?: number | null;
  partialUnitPrice?: number | null;
}

interface ImportPreview {
  totalRows: number;
  validCount: number;
  invalidCount: number;
  warningCount?: number;
  batchId?: string;
  batchNumber?: string;
  barcodePolicy?: "STRICT_UNIQUE" | "WARN_ON_VARIANT_BARCODE" | "ALLOW_PACK_VARIANT_BARCODE" | "AUTO_RECODE_DUPLICATES";
  chunkMode?: "UNLIMITED_AUTO" | "FIXED";
  diffSummary?: ImportDiffSummaryView | null;
  largeFileWarning?: boolean;
  warnings?: string[];
  rowWarnings?: Array<{ rowNumber: number; sku: string; nameAr: string; codes: string[]; messages: string[] }>;
  recommendedChunkSize?: number;
  estimatedChunks?: number;
  previewValidRows?: ImportPreviewRowView[];
  errors: Array<{ rowNumber: number; sku: string; nameAr: string; codes?: string[]; messages: string[] }>;
  errorReportCsvBase64?: string | null;
}

const ERROR_CODE_LABEL_AR: Record<string, string> = {
  DUPLICATE_BARCODE_IN_FILE: "تكرار الباركود داخل الملف",
  DUPLICATE_BARCODE_DB: "تكرار الباركود مع صنف مسجّل مسبقاً",
  DUPLICATE_BARCODE_ACROSS_CHUNKS: "تكرار الباركود عبر دفعات الملف",
  DUPLICATE_SKU_IN_FILE: "تكرار رمز الصنف (SKU) داخل الملف",
  DUPLICATE_SKU_DB: "رمز الصنف (SKU) مسجل مسبقاً",
  DUPLICATE_SKU_ACROSS_CHUNKS: "تكرار رمز الصنف عبر دفعات الملف",
  MISSING_SKU: "رمز الصنف (SKU) مفقود",
  MISSING_NAME_AR: "اسم الصنف بالعربية مفقود",
  INVALID_IMAGE_URL: "رابط صورة رئيسية غير صالح",
  INVALID_GALLERY_URL: "رابط معرض صور غير صالح",
  INVALID_SHORT_VIDEO_URL: "رابط فيديو غير صالح",
  GALLERY_URL_LIMIT_EXCEEDED: "تجاوز الحد الأقصى لصور المعرض (8)",
  UNSUPPORTED_SHORT_VIDEO_FORMAT: "صيغة فيديو غير مدعومة",
};

interface ChunkedImportSessionState {
  fileFingerprint: string;
  fileName: string;
  fileFormat: "XLSX" | "CSV";
  batchId: string | null;
  batchNumber: string | null;
  chunkSize: number;
  chunkMode?: "UNLIMITED_AUTO" | "FIXED";
  duplicatePolicy: "UPDATE" | "REJECT";
  barcodePolicy?: "STRICT_UNIQUE" | "WARN_ON_VARIANT_BARCODE" | "ALLOW_PACK_VARIANT_BARCODE" | "AUTO_RECODE_DUPLICATES";
  commitValidOnly: boolean;
  totalRows: number;
  totalChunks: number;
  nextChunkIndex: number;
  completedChunks: number[];
  committedCount: number;
  createdCount: number;
  updatedCount: number;
  invalidCount: number;
  seenSkus?: string[];
  seenBarcodeOwners?: Record<string, string>;
  paused: boolean;
  completed: boolean;
  lastError: string | null;
}

const IMPORT_RESUME_STORAGE_KEY = "uas_commercial_catalog_import_resume_v1";

const BATCH_STATUS_AR: Record<string, { label: string; cls: string }> = {
  COMMITTED: { label: "معتمد", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300" },
  PARTIAL_COMMITTED: { label: "معتمد جزئياً", cls: "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300" },
  PARTIAL_ERRORS: { label: "مكتمل مع أخطاء", cls: "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300" },
  CLEANED_UP: { label: "تم التنظيف", cls: "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300" },
  ROLLED_BACK: { label: "تم التراجع", cls: "bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300" },
  FAILED: { label: "فشل", cls: "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300" },
};

async function parseImportFileInBrowser(file: File): Promise<{
  rawRows: Array<Record<string, unknown>>;
  fileFormat: "XLSX" | "CSV";
}> {
  const lower = file.name.trim().toLowerCase();
  if (lower.endsWith(".xlsm")) {
    throw new Error("ملفات Excel المحتوية على وحدات ماكرو (.xlsm) غير مسموح بها / Macro-enabled .xlsm files are not allowed");
  }
  const buf = new Uint8Array(await file.arrayBuffer());
  const isBinaryExcel =
    !(lower.endsWith(".csv") || lower.endsWith(".tsv") || lower.endsWith(".txt")) &&
    ((buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) ||
      (buf.length >= 4 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) ||
      lower.endsWith(".xlsx") ||
      lower.endsWith(".xls"));

  let wb: XLSX.WorkBook;
  if (isBinaryExcel) {
    wb = safeReadWorkbookInBrowser(buf, { maxRows: 20_000 });
  } else {
    let text = "";
    if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
      text = new TextDecoder("utf-16le").decode(buf);
    } else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
      text = new TextDecoder("utf-16be").decode(buf);
    } else {
      text = new TextDecoder("utf-8").decode(buf);
      if (text.includes("\uFFFD")) {
        try {
          text = new TextDecoder("windows-1256").decode(buf);
        } catch {
          // keep utf-8 decoded text if windows-1256 not available
        }
      }
    }
    wb = safeReadWorkbookInBrowser(text.replace(/^\uFEFF/, ""), { maxRows: 20_000, raw: true });
  }

  const firstSheet = wb.SheetNames[0];
  if (!firstSheet) {
    return { rawRows: [], fileFormat: isBinaryExcel ? "XLSX" : "CSV" };
  }
  const sheet = wb.Sheets[firstSheet];
  const matrix = sanitizeClientSpreadsheetMatrix(
    XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: "",
      raw: true,
    })
  );

  // Locate header row (first non-empty row with >=2 filled cells in top 15 rows)
  let headerRowIdx = 0;
  const maxScan = Math.min(matrix.length, 15);
  for (let r = 0; r < maxScan; r += 1) {
    const rowCells = Array.isArray(matrix[r]) ? matrix[r] : [];
    const filled = rowCells.filter((c) => String(c ?? "").trim() !== "");
    if (filled.length >= 2) {
      headerRowIdx = r;
      break;
    }
  }

  const headerCells = Array.isArray(matrix[headerRowIdx]) ? matrix[headerRowIdx] : [];
  const activeCols: Array<{ colIndex: number; key: string }> = [];
  for (let c = 0; c < headerCells.length; c += 1) {
    const k = String(headerCells[c] ?? "").trim();
    if (k) activeCols.push({ colIndex: c, key: k });
  }

  const rawRows: Array<Record<string, unknown>> = [];
  for (let r = headerRowIdx + 1; r < matrix.length; r += 1) {
    const rowCells = Array.isArray(matrix[r]) ? matrix[r] : [];
    const obj: Record<string, unknown> = {};
    let hasValue = false;
    for (const col of activeCols) {
      const val = col.colIndex < rowCells.length ? rowCells[col.colIndex] : "";
      obj[col.key] = val;
      if (val !== undefined && val !== null && String(val).trim() !== "") {
        hasValue = true;
      }
    }
    if (hasValue) rawRows.push(obj);
  }

  return { rawRows, fileFormat: isBinaryExcel ? "XLSX" : "CSV" };
}

interface CommercialCatalogControlPanelProps {
  onRefreshParent?: () => Promise<void>;
  onToast?: (msg: string) => void;
}

const ITEM_STATUS_AR: Record<string, string> = {
  ACTIVE: "نشط",
  SEASONAL: "موسمي",
  OUT_OF_STOCK: "نفذت الكمية",
  PAUSED: "موقوف مؤقتاً",
  ARCHIVED: "مؤرشف",
};

export function CommercialCatalogControlPanel({
  onRefreshParent,
  onToast,
}: CommercialCatalogControlPanelProps) {
  const formUid = useId();
  const [items, setItems] = useState<ControlItem[]>([]);
  const [presets, setPresets] = useState<PresetDef[]>([]);
  const [goldenPreviewOpen, setGoldenPreviewOpen] = useState(false);
  const [goldenPreviewItems, setGoldenPreviewItems] = useState<
    Array<{
      sku: string;
      nameAr: string;
      nameEn: string;
      categoryAr: string;
      baseUnitAr: string;
      wholesalePrice: number;
      retailPrice: number;
      minSellPrice: number;
      conversions: Array<{ unitNameAr: string; multiplierToBase: number }>;
    }>
  >([]);
  const [goldenBusy, setGoldenBusy] = useState(false);
  const [warehouses, setWarehouses] = useState<Array<{ id: string; nameAr: string }>>([]);
  const [search, setSearch] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [loading, setLoading] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState("");
  const [selectedPreset, setSelectedPreset] = useState("FOOD_GROCERY");
  const [bulkCtrlBusy, setBulkCtrlBusy] = useState(false);
  const [tablePage, setTablePage] = useState(1);
  const TABLE_PAGE_SIZE = 100;
  const [bulkDeleteModalOpen, setBulkDeleteModalOpen] = useState(false);
  const [importBatches, setImportBatches] = useState<ImportBatchRecord[]>([]);
  const [recentBatchHistory, setRecentBatchHistory] = useState<ImportBatchRecord[]>([]);
  const [cleanupBatchTarget, setCleanupBatchTarget] = useState<{
    id: string;
    batchNumber: string;
    committedItems: number;
    diffSummary?: { createCount?: number; updateCount?: number } | null;
  } | null>(null);

  const archivedCount = useMemo(
    () => items.filter((i) => i.status === "ARCHIVED").length,
    [items]
  );
  const visibleItems = useMemo(
    () => (showArchived ? items : items.filter((i) => i.status !== "ARCHIVED")),
    [items, showArchived]
  );
  const totalTablePages = Math.max(1, Math.ceil(visibleItems.length / TABLE_PAGE_SIZE));
  const safeTablePage = Math.min(tablePage, totalTablePages);
  const pagedVisibleItems = useMemo(() => {
    const start = (safeTablePage - 1) * TABLE_PAGE_SIZE;
    return visibleItems.slice(start, start + TABLE_PAGE_SIZE);
  }, [visibleItems, safeTablePage]);

  const ctrlBulk = useBulkSelection(useMemo(() => visibleItems.map((i) => i.id), [visibleItems]));

  // Inline Per-Cell Edit state
  const [editingCell, setEditingCell] = useState<{
    itemId: string;
    field: "wholesalePrice" | "retailPrice" | "minOrderQty" | "minStockAlert";
    draftValue: string;
  } | null>(null);

  // Quick Add Item Modal/Form (supports "OTHER" inline custom unit/category)
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newSku, setNewSku] = useState("");
  const [newBarcode, setNewBarcode] = useState("");
  const [newNameAr, setNewNameAr] = useState("");
  const [newBrand, setNewBrand] = useState("");
  const [newCategoryCustom, setNewCategoryCustom] = useState("");
  const [newBaseUnitCustom, setNewBaseUnitCustom] = useState("حبة");
  const [newPackLabel, setNewPackLabel] = useState("كرتون");
  const [newPackMultiplier, setNewPackMultiplier] = useState("24");
  const [newBulkPrice, setNewBulkPrice] = useState("");
  const [newPartialPrice, setNewPartialPrice] = useState("");
  const [newOpeningBaseQty, setNewOpeningBaseQty] = useState("0");
  const [newImageUrl, setNewImageUrl] = useState("");
  const [newMediaGallery, setNewMediaGallery] = useState<ItemMediaEntry[]>([]);
  const [newShortVideoUrl, setNewShortVideoUrl] = useState<string | null>(null);
  const [newVideoPosterUrl, setNewVideoPosterUrl] = useState<string | null>(null);
  const [newVideoDurationSec, setNewVideoDurationSec] = useState<number | null>(null);

  // Excel / CSV Import Wizard (chunked atomic + dry-run diff + pause/resume)
  const [showImportWizard, setShowImportWizard] = useState(false);
  const [showBarcodeHub, setShowBarcodeHub] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [importing, setImporting] = useState(false);
  const [importChunkPreset, setImportChunkPreset] = useState<"UNLIMITED" | "250" | "500" | "1000" | "CUSTOM">("UNLIMITED");
  const [customChunkSize, setCustomChunkSize] = useState<number>(500);
  const [importDuplicatePolicy, setImportDuplicatePolicy] = useState<"UPDATE" | "REJECT">("UPDATE");
  const [importBarcodePolicy, setImportBarcodePolicy] = useState<
    "STRICT_UNIQUE" | "WARN_ON_VARIANT_BARCODE" | "ALLOW_PACK_VARIANT_BARCODE" | "AUTO_RECODE_DUPLICATES"
  >("STRICT_UNIQUE");
  const [importCommitValidOnly, setImportCommitValidOnly] = useState<boolean>(false);
  const [chunkSession, setChunkSession] = useState<ChunkedImportSessionState | null>(null);
  const importPauseRef = useRef<boolean>(false);

  const resolvedClientChunkSize = useMemo(() => {
    if (importChunkPreset === "UNLIMITED") return 500;
    if (importChunkPreset === "CUSTOM") {
      return Math.max(25, Math.min(1000, Math.floor(Number(customChunkSize) || 500)));
    }
    return Number(importChunkPreset) || 500;
  }, [importChunkPreset, customChunkSize]);

  const groupedErrorSummary = useMemo(() => {
    const errs = importPreview?.errors || [];
    const groups = new Map<string, { code: string; label: string; count: number; sampleRows: number[] }>();
    for (const er of errs) {
      const codes = er.codes && er.codes.length > 0 ? er.codes : ["VALIDATION_ERROR"];
      for (const c of codes) {
        const cur = groups.get(c) || {
          code: c,
          label: ERROR_CODE_LABEL_AR[c] || c,
          count: 0,
          sampleRows: [],
        };
        cur.count += 1;
        if (cur.sampleRows.length < 5) cur.sampleRows.push(er.rowNumber);
        groups.set(c, cur);
      }
    }
    return Array.from(groups.values()).sort((a, b) => b.count - a.count);
  }, [importPreview]);

  // Per-Item Rich Control Drawer
  const [drawerItem, setDrawerItem] = useState<ControlItem | null>(null);
  const [drawerTab, setDrawerTab] = useState<"stock" | "options" | "offers" | "ledger">("stock");

  // Stock bucket form inside drawer
  const [bucketOp, setBucketOp] = useState<"RECEIVE" | "ADJUST" | "TRANSFER" | "RESERVE">("RECEIVE");
  const [bucketWhId, setBucketWhId] = useState("");
  const [bucketToWhId, setBucketToWhId] = useState("");
  const [bucketQty, setBucketQty] = useState("10");
  const [bucketNote, setBucketNote] = useState("");

  // Option group form inside drawer
  const [optGroupName, setOptGroupName] = useState("أخرى / مخصص");
  const [optCustomGroupName, setOptCustomGroupName] = useState("");
  const [optValuesCsv, setOptValuesCsv] = useState("قياسي، حجم عائلي");

  // Special offer form inside drawer
  const [offerTitle, setOfferTitle] = useState("");
  const [offerType, setOfferType] = useState<"PERCENTAGE" | "BUY_X_GET_Y" | "CLIENT_TIER">("PERCENTAGE");
  const [offerDiscountPct, setOfferDiscountPct] = useState("10");
  const [offerBuyQty, setOfferBuyQty] = useState("10");
  const [offerBonusQty, setOfferBonusQty] = useState("1");
  const [offerClientTier, setOfferClientTier] = useState("VIP");

  const loadControl = useCallback(
    async (manual = false) => {
      setLoading(true);
      try {
        const baseParams = new URLSearchParams();
        if (search.trim()) baseParams.set("search", search.trim());
        baseParams.set("pageSize", "500");

        const collected: ControlItem[] = [];
        let cursor: string | null = null;
        let isFirst = true;

        while (true) {
          const params = new URLSearchParams(baseParams);
          if (cursor) {
            params.set("cursor", cursor);
            params.set("skipMeta", "true");
          }
          const res = await fetch(`/api/ops/inventory/control?${params.toString()}`, { cache: "no-store" });
          if (!res.ok) break;
          const data = (await res.json()) as {
            items?: ControlItem[];
            presets?: PresetDef[];
            warehouses?: Array<{ id: string; nameAr: string }>;
            importBatches?: ImportBatchRecord[];
            recentImportBatchHistory?: ImportBatchRecord[];
            nextCursor?: string | null;
            hasMore?: boolean;
          };

          if (isFirst) {
            setPresets(data.presets || []);
            setWarehouses(data.warehouses || []);
            setImportBatches(data.importBatches || []);
            setRecentBatchHistory(data.recentImportBatchHistory || data.importBatches || []);
            if (!bucketWhId && data.warehouses && data.warehouses.length > 0) {
              setBucketWhId(data.warehouses[0].id);
            }
            isFirst = false;
          }

          if (Array.isArray(data.items) && data.items.length > 0) {
            collected.push(...data.items);
            setItems([...collected]);
          } else if (collected.length === 0) {
            setItems([]);
          }

          if (!data.hasMore || !data.nextCursor) break;
          cursor = data.nextCursor;
        }

        setLastRefreshedAt(new Date().toISOString());
        if (manual) onToast?.(`✅ تم تحديث لوحة الأصناف والمخزون الذكية (${collected.length} صنف)`);
      } catch {
        if (manual) onToast?.("تعذر تحديث لوحة التحكم بالأصناف");
      } finally {
        setLoading(false);
      }
    },
    [search, bucketWhId, onToast]
  );

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadControl(false);
    });
    return () => {
      active = false;
    };
  }, [loadControl]);

  const downloadFromApi = async (url: string, fallbackName: string) => {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) {
        onToast?.("تعذر تنزيل الملف من الخادم");
        return;
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objUrl;
      const disposition = res.headers.get("content-disposition") || "";
      const fileMatch = disposition.match(/filename="?([^"]+)"?/i);
      a.download = fileMatch?.[1] || fallbackName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objUrl);
    } catch {
      onToast?.("تعذر تنزيل الملف من الخادم");
    }
  };

  const openItemDrawer = async (itemId: string, tab: "stock" | "options" | "offers" | "ledger" = "stock") => {
    setDrawerTab(tab);
    try {
      const res = await fetch(`/api/ops/inventory/control?itemId=${encodeURIComponent(itemId)}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as { item?: ControlItem };
      if (data.item) setDrawerItem(data.item);
    } catch {
      onToast?.("تعذر فتح بطاقة التحكم للصنف");
    }
  };

  const commitInlineCell = async (
    itemId: string,
    field: "wholesalePrice" | "retailPrice" | "minOrderQty" | "minStockAlert" | "status" | "offerToggle",
    value: unknown
  ) => {
    try {
      const res = await fetch("/api/ops/inventory/control", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ itemId, field, value }),
      });
      const data = (await res.json()) as { error?: string; item?: ControlItem };
      if (!res.ok) {
        onToast?.(data.error || "تعذر تعديل الخلية");
        return;
      }
      setEditingCell(null);
      if (data.item) {
        setItems((prev) => prev.map((it) => (it.id === data.item!.id ? data.item! : it)));
        if (drawerItem?.id === data.item.id) setDrawerItem(data.item);
      }
      onToast?.("✅ تم تحديث الخلية وتوثيق التعديل في السجل الرقابي");
    } catch {
      onToast?.("تعذر الاتصال بالخادم لتحديث الخلية");
    }
  };

  const handleApplyPreset = async () => {
    const res = await fetch("/api/ops/inventory/control", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "APPLY_SECTOR_PRESET", presetCode: selectedPreset }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      onToast?.(data.error || "تعذر تطبيق القالب التجاري");
      return;
    }
    onToast?.("✅ تم تجهيز تصنيفات ووحدات القالب التجاري بنجاح");
    await loadControl(false);
  };

  const handleOpenGoldenPreview = async () => {
    setGoldenBusy(true);
    try {
      const res = await fetch(
        `/api/ops/inventory/control?previewGoldenPreset=${encodeURIComponent(selectedPreset)}`,
        { cache: "no-store" }
      );
      const data = (await res.json().catch(() => ({}))) as {
        items?: typeof goldenPreviewItems;
        error?: string;
      };
      if (!res.ok || !Array.isArray(data.items)) {
        onToast?.(data.error || "تعذر تحميل معاينة المكتبة القطاعية");
        return;
      }
      setGoldenPreviewItems(data.items);
      setGoldenPreviewOpen(true);
    } finally {
      setGoldenBusy(false);
    }
  };

  const handleSeedGoldenLibrary = async () => {
    setGoldenBusy(true);
    try {
      const res = await fetch("/api/ops/inventory/control", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "SEED_GOLDEN_SECTOR_LIBRARY",
          presetCode: selectedPreset,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        createdCount?: number;
        skippedCount?: number;
        error?: string;
      };
      if (!res.ok) {
        onToast?.(data.error || "تعذر استيراد مكتبة الأصناف القطاعية");
        return;
      }
      onToast?.(
        `✅ تم استيراد مكتبة الأصناف القطاعية: أُضيف ${data.createdCount ?? 0} صنف، وتخطي ${data.skippedCount ?? 0} موجود مسبقاً`
      );
      setGoldenPreviewOpen(false);
      await Promise.all([loadControl(false), onRefreshParent?.()]);
    } finally {
      setGoldenBusy(false);
    }
  };

  const handleCreateFullItem = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch("/api/ops/inventory/control", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "UPSERT_ITEM_FULL",
        duplicatePolicy: "REJECT",
        sku: newSku || undefined,
        barcode: newBarcode.trim() || undefined,
        nameAr: newNameAr,
        brand: newBrand || undefined,
        customCategoryName: newCategoryCustom || undefined,
        customBaseUnitName: newBaseUnitCustom || "حبة",
        wholesalePrice: Number(newPartialPrice || 0),
        retailPrice: Number(newPartialPrice || 0),
        openingQtyBase: Number(newOpeningBaseQty || 0),
        imageUrl: newImageUrl.trim() || undefined,
        mediaGallery: newMediaGallery,
        shortVideoUrl: newShortVideoUrl,
        videoPosterUrl: newVideoPosterUrl,
        videoDurationSec: newVideoDurationSec,
        units: [
          {
            customUnitLabel: newPackLabel || "كرتون",
            unitName: newPackLabel || "كرتون",
            multiplierToBase: Math.max(1, Number(newPackMultiplier || 1)),
            allowBulk: true,
            allowPartial: false,
            bulkUnitPrice: Number(newBulkPrice || 0),
            partialUnitPrice: Number(newPartialPrice || 0),
          },
        ],
      }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      onToast?.(data.error || "تعذر إضافة الصنف التجاري");
      return;
    }
    setNewSku("");
    setNewBarcode("");
    setNewNameAr("");
    setNewBulkPrice("");
    setNewPartialPrice("");
    setNewImageUrl("");
    setShowCreateForm(false);
    onToast?.("✅ تم إنشاء بطاقة الصنف التجارية وتجهيز وحداتها بنجاح");
    await Promise.all([loadControl(false), onRefreshParent?.()]);
  };

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      try {
        const raw = window.localStorage.getItem(IMPORT_RESUME_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as ChunkedImportSessionState;
          if (parsed && parsed.batchId && !parsed.completed) {
            setChunkSession(parsed);
          }
        }
      } catch {
        // ignore storage errors
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const persistResumeSession = useCallback((next: ChunkedImportSessionState | null) => {
    setChunkSession(next);
    try {
      if (!next || next.completed) {
        window.localStorage.removeItem(IMPORT_RESUME_STORAGE_KEY);
      } else {
        window.localStorage.setItem(IMPORT_RESUME_STORAGE_KEY, JSON.stringify(next));
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const downloadBase64Csv = (base64: string, fileName: string) => {
    try {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const blob = new Blob([bytes], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      onToast?.("تعذر تنزيل ملف الأخطاء CSV");
    }
  };

  const runDryRunPreview = async (
    previewMode: "DRY_RUN" | "STAGED_PREVIEW" = "DRY_RUN"
  ): Promise<ImportPreview | null> => {
    if (!importFile) {
      onToast?.("يرجى اختيار ملف Excel أو CSV أولاً");
      return null;
    }
    setImporting(true);
    try {
      const form = new FormData();
      form.append("file", importFile);
      form.append("mode", previewMode);
      form.append("duplicatePolicy", importDuplicatePolicy);
      form.append("barcodePolicy", importBarcodePolicy);
      form.append("chunkSize", importChunkPreset === "UNLIMITED" ? "UNLIMITED" : String(resolvedClientChunkSize));
      const res = await fetch("/api/ops/inventory/import", {
        method: "POST",
        body: form,
      });
      const data = (await res.json()) as ImportPreview & { error?: string };
      if (!res.ok) {
        onToast?.(data.error || "تعذر فحص ملف الاستيراد");
        return null;
      }
      setImportPreview(data);
      if (data.largeFileWarning) {
        onToast?.(
          `⚠️ ملف كبير (${data.totalRows} صف): جاهز للاعتماد التلقائي عبر ${data.estimatedChunks || Math.ceil(data.totalRows / resolvedClientChunkSize)} دفعات ذرية`
        );
      } else {
        onToast?.(
          `✅ اكتمل الفحص: إنشاء ${data.diffSummary?.createCount ?? data.validCount} • تحديث ${data.diffSummary?.updateCount ?? 0} • تحذيرات ${data.warningCount ?? 0} • أخطاء ${data.invalidCount}`
        );
      }
      return data;
    } catch {
      onToast?.("تعذر قراءة أو رفع ملف الاستيراد");
      return null;
    } finally {
      setImporting(false);
    }
  };

  const runChunkedCommit = async (resume = false) => {
    if (!importFile) {
      onToast?.(
        resume
          ? "يرجى إعادة اختيار نفس الملف لاستكمال الاعتماد من نقطة التوقف"
          : "يرجى اختيار ملف Excel أو CSV أولاً"
      );
      return;
    }

    const fingerprint = `${importFile.name}:${importFile.size}:${importFile.lastModified}`;
    const canResume =
      resume &&
      chunkSession &&
      !chunkSession.completed &&
      chunkSession.batchId &&
      chunkSession.fileName === importFile.name;

    importPauseRef.current = false;
    setImporting(true);

    try {
      // For strict atomic commit (!commitValidOnly) starting fresh, pre-validate entire file before committing chunk 0
      if (!canResume && !importCommitValidOnly) {
        const dryForm = new FormData();
        dryForm.append("file", importFile);
        dryForm.append("mode", "DRY_RUN");
        dryForm.append("duplicatePolicy", importDuplicatePolicy);
        dryForm.append("barcodePolicy", importBarcodePolicy);
        dryForm.append("chunkSize", importChunkPreset === "UNLIMITED" ? "UNLIMITED" : String(resolvedClientChunkSize));
        const dryRes = await fetch("/api/ops/inventory/import", {
          method: "POST",
          body: dryForm,
        });
        const dryData = (await dryRes.json()) as ImportPreview & { error?: string };
        setImportPreview(dryData);
        if (!dryRes.ok) {
          onToast?.(dryData.error || "فشل فحص الملف قبل الاعتماد");
          return;
        }
        if (dryData.invalidCount > 0) {
          onToast?.(
            `يوجد ${dryData.invalidCount} صفوف غير صالحة — لم يتم حفظ أي دفعة. حمّل تقرير الأخطاء CSV أو عدّل سياسة الباركود أو فعّل اعتماد الصفوف الصالحة فقط.`
          );
          return;
        }
      }

      const parsedClient = await parseImportFileInBrowser(importFile);
      const totalRows = parsedClient.rawRows.length;
      if (totalRows === 0) {
        onToast?.("الملف فارغ ولا توجد صفوف بيانات للاعتماد");
        return;
      }

      const effectiveChunkSize = canResume ? chunkSession.chunkSize : resolvedClientChunkSize;
      const effectiveChunkMode = canResume
        ? chunkSession.chunkMode || "FIXED"
        : importChunkPreset === "UNLIMITED"
          ? "UNLIMITED_AUTO"
          : "FIXED";
      const effectiveDupPolicy = canResume ? chunkSession.duplicatePolicy : importDuplicatePolicy;
      const effectiveBarcodePolicy = canResume
        ? chunkSession.barcodePolicy || "STRICT_UNIQUE"
        : importBarcodePolicy;
      const effectiveValidOnly = canResume ? chunkSession.commitValidOnly : importCommitValidOnly;
      const totalChunks = Math.max(1, Math.ceil(totalRows / effectiveChunkSize));

      let session: ChunkedImportSessionState = canResume
        ? { ...chunkSession, paused: false, lastError: null, totalRows, totalChunks }
        : {
            fileFingerprint: fingerprint,
            fileName: importFile.name,
            fileFormat: parsedClient.fileFormat,
            batchId: null,
            batchNumber: null,
            chunkSize: effectiveChunkSize,
            chunkMode: effectiveChunkMode,
            duplicatePolicy: effectiveDupPolicy,
            barcodePolicy: effectiveBarcodePolicy,
            commitValidOnly: effectiveValidOnly,
            totalRows,
            totalChunks,
            nextChunkIndex: 0,
            completedChunks: [],
            committedCount: 0,
            createdCount: 0,
            updatedCount: 0,
            invalidCount: 0,
            seenSkus: [],
            seenBarcodeOwners: {},
            paused: false,
            completed: false,
            lastError: null,
          };

      persistResumeSession(session);

      const accumulatedSkus = new Set<string>(session.seenSkus || []);
      const accumulatedBarcodeOwners: Record<string, string> = { ...(session.seenBarcodeOwners || {}) };

      const startChunk = session.nextChunkIndex;
      for (let chunkIdx = startChunk; chunkIdx < totalChunks; chunkIdx += 1) {
        if (importPauseRef.current) {
          session = {
            ...session,
            paused: true,
            nextChunkIndex: chunkIdx,
            seenSkus: Array.from(accumulatedSkus),
            seenBarcodeOwners: accumulatedBarcodeOwners,
          };
          persistResumeSession(session);
          onToast?.(`⏸ تم إيقاف الاستيراد مؤقتاً عند الدفعة ${chunkIdx}/${totalChunks} — يمكنك الاستئناف في أي وقت.`);
          await loadControl(false);
          return;
        }

        const start = chunkIdx * effectiveChunkSize;
        const slice = parsedClient.rawRows.slice(start, start + effectiveChunkSize);

        const res = await fetch("/api/ops/inventory/import", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Idempotency-Key": `imp-chunk-${session.batchId || fingerprint}-${chunkIdx}-${Date.now()}`,
          },
          body: JSON.stringify({
            mode: "COMMIT",
            fileName: importFile.name,
            fileFormat: parsedClient.fileFormat,
            duplicatePolicy: effectiveDupPolicy,
            barcodePolicy: effectiveBarcodePolicy,
            commitValidOnly: effectiveValidOnly,
            chunkSize: effectiveChunkMode === "UNLIMITED_AUTO" ? "UNLIMITED" : effectiveChunkSize,
            batchId: session.batchId || undefined,
            chunkIndex: chunkIdx,
            totalChunks,
            totalFileRows: totalRows,
            rowOffset: start,
            priorSeenSkus: Array.from(accumulatedSkus),
            priorSeenBarcodes: Object.keys(accumulatedBarcodeOwners),
            priorSeenBarcodeOwners: accumulatedBarcodeOwners,
            rows: slice,
          }),
        });

        const data = (await res.json()) as {
          success?: boolean;
          error?: string;
          batchId?: string;
          batchNumber?: string;
          completed?: boolean;
          committedCount?: number;
          createdCount?: number;
          updatedCount?: number;
          invalidCount?: number;
          warningCount?: number;
          seenSkus?: string[];
          seenBarcodeOwners?: Record<string, string>;
          diffSummary?: ImportDiffSummaryView;
          chunkProgress?: ImportChunkProgressView;
          errors?: ImportPreview["errors"];
          rowWarnings?: ImportPreview["rowWarnings"];
          errorReportCsvBase64?: string | null;
        };

        if (Array.isArray(data.seenSkus)) {
          for (const s of data.seenSkus) accumulatedSkus.add(s);
        }
        if (data.seenBarcodeOwners && typeof data.seenBarcodeOwners === "object") {
          Object.assign(accumulatedBarcodeOwners, data.seenBarcodeOwners);
        }

        if (!res.ok) {
          session = {
            ...session,
            batchId: data.batchId || session.batchId,
            batchNumber: data.batchNumber || session.batchNumber,
            paused: true,
            nextChunkIndex: chunkIdx,
            lastError: data.error || `تعذر اعتماد الدفعة ${chunkIdx + 1}/${totalChunks}`,
          };
          persistResumeSession(session);
          if (data.errors && data.errors.length > 0) {
            setImportPreview((prev) => ({
              totalRows: prev?.totalRows ?? totalRows,
              validCount: data.committedCount ?? prev?.validCount ?? 0,
              invalidCount: data.invalidCount ?? data.errors?.length ?? 0,
              batchId: data.batchId || session.batchId || prev?.batchId,
              batchNumber: data.batchNumber || session.batchNumber || prev?.batchNumber,
              diffSummary: data.diffSummary || prev?.diffSummary,
              errors: data.errors || [],
              errorReportCsvBase64: data.errorReportCsvBase64 ?? prev?.errorReportCsvBase64,
            }));
          }
          onToast?.(session.lastError || "توقف الاستيراد مع وجود أخطاء");
          await loadControl(false);
          return;
        }

        const nextIdx =
          data.chunkProgress?.nextChunkIndex !== undefined && data.chunkProgress.nextChunkIndex !== null
            ? data.chunkProgress.nextChunkIndex
            : chunkIdx + 1;
        const done = Boolean(data.completed) || chunkIdx + 1 >= totalChunks;

        session = {
          ...session,
          batchId: data.batchId || session.batchId,
          batchNumber: data.batchNumber || session.batchNumber,
          completedChunks: data.chunkProgress?.completedChunks || [
            ...session.completedChunks,
            chunkIdx,
          ],
          nextChunkIndex: done ? totalChunks : nextIdx,
          committedCount: data.committedCount ?? session.committedCount,
          createdCount: data.createdCount ?? data.diffSummary?.createCount ?? session.createdCount,
          updatedCount: data.updatedCount ?? data.diffSummary?.updateCount ?? session.updatedCount,
          invalidCount: data.invalidCount ?? session.invalidCount,
          paused: false,
          completed: done,
          lastError: null,
        };
        persistResumeSession(session);

        if (done) {
          setImportPreview((prev) => ({
            totalRows,
            validCount: session.committedCount,
            invalidCount: session.invalidCount,
            batchId: session.batchId || prev?.batchId,
            batchNumber: session.batchNumber || prev?.batchNumber,
            diffSummary: data.diffSummary || prev?.diffSummary,
            errors: data.errors || prev?.errors || [],
            errorReportCsvBase64: data.errorReportCsvBase64 ?? prev?.errorReportCsvBase64,
          }));
          onToast?.(
            `✅ اكتمل الاستيراد (${session.batchNumber || "IMP"}): اعتماد ${session.committedCount} صنفاً (إنشاء ${session.createdCount} • تحديث ${session.updatedCount})`
          );
          await Promise.all([loadControl(false), onRefreshParent?.()]);
        }
      }
    } catch {
      onToast?.("تعذر استكمال عملية الاستيراد المجزأ — يمكنك الاستئناف من آخر دفعة مكتملة.");
    } finally {
      setImporting(false);
    }
  };

  const [bucketBusy, setBucketBusy] = useState(false);
  const intentKeysRef = useRef(new Map<string, string>());

  const handleDrawerBucketSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!drawerItem || !bucketWhId || bucketBusy) return;
    const bktFp = JSON.stringify({
      op: bucketOp,
      item: drawerItem.id,
      wh: bucketWhId,
      to: bucketOp === "TRANSFER" ? bucketToWhId : "",
      q: Number(bucketQty || 0),
      n: bucketNote || "",
    });
    setBucketBusy(true);
    try {
      const res = await fetch("/api/ops/inventory/control", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": getIntentIdempotencyKey(intentKeysRef.current, bktFp, "bkt"),
        },
        body: JSON.stringify({
          action: "BUCKET_ACTION",
          bucketAction: bucketOp,
          itemId: drawerItem.id,
          warehouseId: bucketWhId,
          toWarehouseId: bucketOp === "TRANSFER" ? bucketToWhId : undefined,
          qtyBase: Number(bucketQty || 0),
          deltaBaseQty: bucketOp === "ADJUST" ? Number(bucketQty || 0) : undefined,
          notes: bucketNote || undefined,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        onToast?.(data.error || "تعذر تنفيذ حركة المخزون");
        return;
      }
      clearIntentIdempotencyKey(intentKeysRef.current, bktFp);
      onToast?.("✅ تم تحديث أرصدة المخزن بنجاح");
      await Promise.all([openItemDrawer(drawerItem.id, "stock"), loadControl(false), onRefreshParent?.()]);
    } catch {
      onToast?.("⚠️ خطأ في الاتصال أثناء تنفيذ حركة المخزون");
    } finally {
      setBucketBusy(false);
    }
  };

  const handleDrawerSaveOptions = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!drawerItem) return;
    const effectiveGroup =
      optGroupName === "أخرى / مخصص" ? optCustomGroupName.trim() : optGroupName.trim();
    const values = optValuesCsv
      .split(/[،,]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((labelAr) => ({ labelAr }));

    const res = await fetch("/api/ops/inventory/control", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "UPSERT_OPTION_MATRIX",
        itemId: drawerItem.id,
        optionGroups: effectiveGroup ? [{ nameAr: effectiveGroup, isCustom: true, values }] : [],
      }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      onToast?.(data.error || "تعذر حفظ الخيارات");
      return;
    }
    onToast?.("✅ تم تحديث مصفوفة الخيارات المتعددة");
    await Promise.all([openItemDrawer(drawerItem.id, "options"), loadControl(false)]);
  };

  const handleDrawerAddOffer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!drawerItem || !offerTitle.trim()) return;
    const res = await fetch("/api/ops/inventory/control", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "UPSERT_SPECIAL_OFFER",
        itemId: drawerItem.id,
        titleAr: offerTitle,
        offerType,
        saleModeTarget: "BOTH",
        discountPct: offerType === "PERCENTAGE" || offerType === "CLIENT_TIER" ? Number(offerDiscountPct || 0) : 0,
        buyQty: offerType === "BUY_X_GET_Y" ? Number(offerBuyQty || 10) : undefined,
        bonusQty: offerType === "BUY_X_GET_Y" ? Number(offerBonusQty || 1) : undefined,
        clientTier: offerType === "CLIENT_TIER" ? offerClientTier : undefined,
      }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      onToast?.(data.error || "تعذر إضافة العرض الخاص");
      return;
    }
    setOfferTitle("");
    onToast?.("✅ تم إضافة وتفعيل العرض الخاص");
    await Promise.all([openItemDrawer(drawerItem.id, "offers"), loadControl(false)]);
  };

  const handleBulkControlAction = async (
    bulkOp: "PUBLISH_PORTAL" | "UNPUBLISH_PORTAL" | "SET_STATUS",
    status?: "ACTIVE" | "PAUSED"
  ) => {
    if (ctrlBulk.selectedIds.length === 0) return;
    setBulkCtrlBusy(true);
    try {
      const CHUNK = 500;
      const allIds = ctrlBulk.selectedIds;
      let totalUpdated = 0;
      let lastMessage = "";
      for (let i = 0; i < allIds.length; i += CHUNK) {
        const slice = allIds.slice(i, i + CHUNK);
        const res = await fetch("/api/ops/inventory/control", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Idempotency-Key": `ctrl-bulk-${bulkOp}-${i}-${Date.now()}`,
          },
          body: JSON.stringify({
            action: "BULK_CONTROL_ACTION",
            bulkOp,
            status,
            itemIds: slice,
          }),
        });
        const data = (await res.json()) as { message?: string; error?: string; updatedCount?: number };
        if (!res.ok) {
          onToast?.(data.error || "تعذر التنفيذ الجماعي");
          return;
        }
        totalUpdated += Number(data.updatedCount ?? slice.length);
        if (data.message) lastMessage = data.message;
      }
      onToast?.(
        allIds.length > CHUNK
          ? `✅ تم التنفيذ الجماعي على ${totalUpdated} صنفاً عبر دفعات متتالية`
          : lastMessage || "✅ تم التنفيذ الجماعي بنجاح"
      );
      ctrlBulk.clearSelection();
      await Promise.all([loadControl(false), onRefreshParent?.()]);
    } finally {
      setBulkCtrlBusy(false);
    }
  };

  const handleConfirmBulkDelete = async (referencedPolicy: "ARCHIVE" | "SKIP") => {
    if (!cleanupBatchTarget && ctrlBulk.selectedIds.length === 0) return;
    setBulkCtrlBusy(true);
    try {
      if (cleanupBatchTarget) {
        const res = await fetch("/api/ops/inventory/control", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "CLEANUP_IMPORT_BATCH",
            batchId: cleanupBatchTarget.id,
            referencedPolicy,
          }),
        });
        const data = (await res.json()) as { message?: string; error?: string };
        onToast?.(res.ok ? data.message || "✅ تم الحذف بنجاح" : data.error || "تعذر الحذف");
        if (!res.ok) return;
      } else {
        const CHUNK = 500;
        const allIds = ctrlBulk.selectedIds;
        let deletedTotal = 0;
        let archivedTotal = 0;
        let skippedTotal = 0;
        let lastMsg = "";
        for (let i = 0; i < allIds.length; i += CHUNK) {
          const slice = allIds.slice(i, i + CHUNK);
          const res = await fetch("/api/ops/inventory/control", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Idempotency-Key": `ctrl-del-${i}-${Date.now()}`,
            },
            body: JSON.stringify({
              action: "BULK_CONTROL_ACTION",
              bulkOp: "BULK_DELETE",
              itemIds: slice,
              referencedPolicy,
            }),
          });
          const data = (await res.json()) as {
            message?: string;
            error?: string;
            deletedCount?: number;
            archivedCount?: number;
            skippedCount?: number;
          };
          if (!res.ok) {
            onToast?.(data.error || "تعذر الحذف");
            return;
          }
          deletedTotal += Number(data.deletedCount ?? 0);
          archivedTotal += Number(data.archivedCount ?? 0);
          skippedTotal += Number(data.skippedCount ?? 0);
          if (data.message) lastMsg = data.message;
        }
        onToast?.(
          allIds.length > CHUNK
            ? `✅ حذف نهائي: ${deletedTotal} • أرشفة: ${archivedTotal} • تخطي: ${skippedTotal}`
            : lastMsg || "✅ تم حذف المحدد بنجاح"
        );
      }
      setBulkDeleteModalOpen(false);
      setCleanupBatchTarget(null);
      ctrlBulk.clearSelection();
      await Promise.all([loadControl(false), onRefreshParent?.()]);
    } finally {
      setBulkCtrlBusy(false);
    }
  };

  const handleBulkExportControlCsv = () => {
    const selectedRows = visibleItems.filter((i) => ctrlBulk.selectedSet.has(i.id));
    if (selectedRows.length === 0) return;
    const headers = ["SKU", "اسم الصنف", "الفعلي", "المحجوز", "المتاح", "سعر الجملة", "سعر التجزئة", "الحالة"];
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [
      headers.map(esc).join(","),
      ...selectedRows.map((i) =>
        [
          i.sku,
          i.nameAr,
          i.onHandBaseQty,
          i.reservedBaseQty,
          i.availableBaseQty,
          i.wholesalePrice,
          i.retailPrice,
          i.status || "ACTIVE",
        ]
          .map(esc)
          .join(",")
      ),
    ];
    const blob = new Blob([`\uFEFF${lines.join("\n")}`], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `catalog-selected-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onToast?.(`✅ تم تصدير ${selectedRows.length} صنفاً إلى CSV`);
  };

  return (
    <section dir="rtl" className="space-y-4 pb-24 sm:pb-10">
      {/* Control Toolbar */}
      <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-emerald-600" />
              <span>لوحة التحكم الذكية للكتالوج والأصناف المتعددة (مستوى الصنف والخلية)</span>
            </h3>
            <p className="text-[11px] text-slate-500">
              انقر نقراً مزدوجاً على أي خلية سعر أو حد أدنى أو حالة لتعديلها فوراً مع التوثيق الرقابي.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {lastRefreshedAt && (
              <span className="text-[10px] font-mono text-slate-400">
                آخر تحديث: {formatRefreshTimestamp(lastRefreshedAt)}
              </span>
            )}
            <button
              type="button"
              onClick={() => void loadControl(true)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>{loading ? "جاري التحديث..." : "تحديث"}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowBarcodeHub((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold ${
                showBarcodeHub
                  ? "border-emerald-500 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                  : "border-emerald-300 text-emerald-700 dark:text-emerald-300"
              }`}
            >
              <ScanBarcode className="w-3.5 h-3.5" />
              <span>مركز الباركود والملصقات</span>
            </button>
            <button
              type="button"
              onClick={() => setShowImportWizard((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-indigo-300 text-indigo-700 dark:text-indigo-300 text-xs font-bold"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>استيراد Excel / CSV</span>
            </button>
            <button
              type="button"
              onClick={() => setShowCreateForm((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl accent-bg text-xs font-extrabold"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>+ صنف تجاري شامل</span>
            </button>
          </div>
        </div>

        {/* Search & Sector Preset Bar */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
          <input id={`${formUid}-f1`} name="input_field_1" aria-label="بحث بالاسم، SKU، الباركود، العلامة التجارية أو الوسوم"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="بحث بالاسم، SKU، الباركود، العلامة التجارية أو الوسوم..."
            className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5"
          />
          <div className="flex items-center gap-2 md:col-span-2">
            <select id={`${formUid}-f2`} name="select_field_2" aria-label="اختيار قيمة"
              value={selectedPreset}
              onChange={(e) => setSelectedPreset(e.target.value)}
              className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
            >
              {presets.map((p) => (
                <option key={p.code} value={p.code}>
                  قالب نشاط: {p.nameAr}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleApplyPreset}
              className="px-3 py-1.5 rounded-xl border border-emerald-300 text-emerald-700 dark:text-emerald-300 font-bold"
            >
              تجهيز القالب
            </button>
            <button
              type="button"
              disabled={goldenBusy}
              onClick={() => void handleOpenGoldenPreview()}
              data-testid="open-golden-library-btn"
              className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-bold"
            >
              استيراد مكتبة أصناف قطاعية (قالب جاهز)
            </button>
            {(archivedCount > 0 || showArchived) && (
              <button
                type="button"
                onClick={() => setShowArchived((v) => !v)}
                className={`px-3 py-1.5 rounded-xl border font-bold ${showArchived
                  ? "border-amber-400 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                  : "border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"
                  }`}
              >
                {showArchived ? "إخفاء المؤرشف" : `عرض المؤرشف (${archivedCount})`}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Golden Sector Starter Library Preview & Seed Modal */}
      {goldenPreviewOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setGoldenPreviewOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-3xl max-h-[85vh] bg-white dark:bg-slate-950 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <div>
                <h4 className="font-black text-sm">
                  مكتبة الأصناف القطاعية الجاهزة ({selectedPreset})
                </h4>
                <p className="text-[11px] text-slate-500">
                  استيراد اختياري للمنشأة الحالية فقط — يتم تخطي أي SKU موجود مسبقاً مع تكلفة ابتدائية 0 قابلة للتعديل.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setGoldenPreviewOpen(false)}
                className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-bold"
              >
                إغلاق
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2 text-start">SKU</th>
                    <th className="py-2 text-start">الصنف</th>
                    <th className="py-2 text-start">الوحدات</th>
                    <th className="py-2 text-start">جملة / تجزئة / أدنى بيع</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {goldenPreviewItems.map((it) => (
                    <tr key={it.sku}>
                      <td className="py-2 font-mono font-bold"><bdi dir="ltr">{it.sku}</bdi></td>
                      <td className="py-2">
                        <div className="font-bold">{it.nameAr}</div>
                        <div className="text-[10px] text-slate-400">{it.nameEn}</div>
                      </td>
                      <td className="py-2 text-[11px]">
                        {it.conversions.map((c) => `${c.unitNameAr} (×${c.multiplierToBase})`).join(" • ")}
                      </td>
                      <td className="py-2 font-mono text-[11px]">
                        {it.wholesalePrice} / {it.retailPrice} / {it.minSellPrice}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50 dark:bg-slate-900/50">
              <a
                href={`/api/ops/inventory/control?downloadGoldenPreset=${encodeURIComponent(selectedPreset)}`}
                className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                تحميل كملف Excel (.xlsx)
              </a>
              <button
                type="button"
                disabled={goldenBusy}
                onClick={() => void handleSeedGoldenLibrary()}
                data-testid="confirm-seed-golden-library-btn"
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-black"
              >
                {goldenBusy
                  ? "جاري الاستيراد..."
                  : `اعتماد واستيراد ${goldenPreviewItems.length} صنف للمنشأة`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Universal Barcode & Label Printing Hub */}
      {showBarcodeHub && (
        <BarcodeControlPanel
          onToast={onToast}
          onRefreshParent={async () => {
            await Promise.all([loadControl(false), onRefreshParent?.()]);
          }}
        />
      )}

      {/* Optional Excel / CSV Import Wizard */}
      {showImportWizard && (
        <div className="card-surface rounded-2xl p-4 border border-indigo-200 dark:border-indigo-900 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-black text-indigo-800 dark:text-indigo-200 flex items-center gap-1.5">
              <Upload className="w-4 h-4" />
              <span>معالج استيراد كتالوج الأصناف من Excel / CSV (تحقق مسبق + اعتماد ذري)</span>
            </h4>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  void downloadFromApi(
                    "/api/ops/inventory/import?action=template&format=xlsx",
                    "uas-catalog-import-template.xlsx"
                  )
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 font-bold"
              >
                <Download className="w-3.5 h-3.5" />
                <span>قالب Excel (.xlsx)</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  void downloadFromApi(
                    "/api/ops/inventory/import?action=template&format=csv",
                    "uas-catalog-import-template.csv"
                  )
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 font-bold"
              >
                <Download className="w-3.5 h-3.5" />
                <span>قالب CSV</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  void downloadFromApi(
                    "/api/ops/inventory/import?action=template&format=csv&lang=ar",
                    "uas-catalog-import-template-ar.csv"
                  )
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 font-bold"
              >
                <Download className="w-3.5 h-3.5" />
                <span>قالب CSV (عربي)</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input id={`${formUid}-f3`} name="file_field_3" aria-label="رفع ملف"
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={(e) => {
                setImportFile(e.target.files?.[0] || null);
                setImportPreview(null);
              }}
              className="text-xs"
            />
            <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300">
              <span>حجم الدفعة:</span>
              <select id="fld-commercialcatalogcontrolpanel-1" name="fld_commercialcatalogcontrolpanel_2"
                aria-label="حجم الدفعة الفرعية"
                data-testid="catalog-import-chunk-size"
                value={importChunkPreset}
                disabled={importing}
                onChange={(e) =>
                  setImportChunkPreset(
                    e.target.value as "UNLIMITED" | "250" | "500" | "1000" | "CUSTOM"
                  )
                }
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] font-mono"
              >
                <option value="UNLIMITED">غير محدود — كافة الصفوف (تقسيم تلقائي × 500)</option>
                <option value="250">250 صف / دفعة</option>
                <option value="500">500 صف / دفعة</option>
                <option value="1000">1000 صف / دفعة</option>
                <option value="CUSTOM">حجم مخصص...</option>
              </select>
            </label>
            {importChunkPreset === "CUSTOM" && (
              <input id="fld-commercialcatalogcontrolpanel-3" name="fld_commercialcatalogcontrolpanel_4"
                type="number"
                min={25}
                max={1000}
                step={25}
                aria-label="عدد الصفوف المخصص لكل دفعة"
                value={customChunkSize}
                disabled={importing}
                onChange={(e) => setCustomChunkSize(Number(e.target.value) || 500)}
                className="w-20 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] font-mono"
              />
            )}
            <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300">
              <span>عند تكرار SKU:</span>
              <select id="fld-commercialcatalogcontrolpanel-5" name="fld_commercialcatalogcontrolpanel_6"
                aria-label="سياسة تكرار رمز الصنف"
                value={importDuplicatePolicy}
                disabled={importing}
                onChange={(e) => setImportDuplicatePolicy(e.target.value as "UPDATE" | "REJECT")}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px]"
              >
                <option value="UPDATE">تحديث الصنف الموجود</option>
                <option value="REJECT">رفض المكرر كتعارض</option>
              </select>
            </label>
            <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300">
              <span>سياسة الباركود:</span>
              <select id="fld-commercialcatalogcontrolpanel-7" name="fld_commercialcatalogcontrolpanel_8"
                aria-label="سياسة تكرار الباركود"
                data-testid="catalog-import-barcode-policy"
                value={importBarcodePolicy}
                disabled={importing}
                onChange={(e) =>
                  setImportBarcodePolicy(
                    e.target.value as
                      | "STRICT_UNIQUE"
                      | "WARN_ON_VARIANT_BARCODE"
                      | "ALLOW_PACK_VARIANT_BARCODE"
                      | "AUTO_RECODE_DUPLICATES"
                  )
                }
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px]"
              >
                <option value="STRICT_UNIQUE">صارم (باركود فريد لكل صنف)</option>
                <option value="WARN_ON_VARIANT_BARCODE">تحذير للأصناف الفرعية (-v2)</option>
                <option value="ALLOW_PACK_VARIANT_BARCODE">سماح بمشاركة الباركود للعبوات/الفئات</option>
                <option value="AUTO_RECODE_DUPLICATES">إعادة ترميز تلقائية للباركود المكرر (مع حفظ البديل)</option>
              </select>
            </label>
            <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300 cursor-pointer">
              <input id="fld-commercialcatalogcontrolpanel-9" name="fld_commercialcatalogcontrolpanel_10"
                type="checkbox"
                checked={importCommitValidOnly}
                disabled={importing}
                onChange={(e) => setImportCommitValidOnly(e.target.checked)}
                className="rounded accent-indigo-600"
              />
              <span>اعتماد الصالح فقط وتصدير الأخطاء</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={importing || !importFile}
              onClick={() => void runDryRunPreview()}
              className="px-3 py-1.5 rounded-xl border border-indigo-400 font-bold disabled:opacity-50"
            >
              معاينة وفحص الفروقات (Dry-Run)
            </button>
            <button
              type="button"
              disabled={importing || !importFile}
              onClick={() => void runChunkedCommit(false)}
              className="px-3 py-1.5 rounded-xl accent-bg font-extrabold disabled:opacity-50"
            >
              {importing ? "جاري الاعتماد الذري المجزأ..." : "اعتماد وحفظ ذرياً (مجزأ)"}
            </button>
            {importing && (
              <button
                type="button"
                onClick={() => {
                  importPauseRef.current = true;
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-amber-400 text-amber-700 dark:text-amber-300 font-bold"
              >
                <Pause className="w-3.5 h-3.5" />
                <span>إيقاف مؤقت</span>
              </button>
            )}
            {!importing && chunkSession && !chunkSession.completed && chunkSession.batchId && (
              <button
                type="button"
                onClick={() => void runChunkedCommit(true)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold"
              >
                <Play className="w-3.5 h-3.5" />
                <span>
                  استئناف الدفعة {chunkSession.batchNumber || ""} ({chunkSession.completedChunks.length}/{chunkSession.totalChunks})
                </span>
              </button>
            )}
          </div>

          {chunkSession && (
            <div className="rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-indigo-800 dark:text-indigo-200">
                    {chunkSession.batchNumber || "جاري إنشاء الدفعة..."}
                  </span>
                  {chunkSession.batchId && (
                    <span className="text-[10px] font-mono text-slate-500">ID: {chunkSession.batchId}</span>
                  )}
                  <span className="text-slate-600 dark:text-slate-300">
                    الدفعات: {chunkSession.completedChunks.length} / {chunkSession.totalChunks} (حجم {chunkSession.chunkSize})
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-emerald-700 dark:text-emerald-300">معتمد: {chunkSession.committedCount}</span>
                  <span className="text-sky-700 dark:text-sky-300">إنشاء: {chunkSession.createdCount}</span>
                  <span className="text-indigo-700 dark:text-indigo-300">تحديث: {chunkSession.updatedCount}</span>
                  {chunkSession.invalidCount > 0 && (
                    <span className="text-rose-600">أخطاء: {chunkSession.invalidCount}</span>
                  )}
                </div>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className={`h-full transition-all ${chunkSession.completed ? "bg-emerald-600" : chunkSession.paused ? "bg-amber-500" : "bg-indigo-600"}`}
                  style={{
                    width: `${Math.min(100, Math.round((chunkSession.completedChunks.length / Math.max(1, chunkSession.totalChunks)) * 100))}%`,
                  }}
                />
              </div>
              {chunkSession.lastError && (
                <div className="text-[11px] font-bold text-rose-700 dark:text-rose-300">
                  ⚠️ {chunkSession.lastError}
                </div>
              )}
              {!importing && !chunkSession.completed && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="text-slate-600 dark:text-slate-400">
                    {importFile?.name === chunkSession.fileName
                      ? "جاهز للاستئناف من الدفعة التالية دون تكرار الدفعات المكتملة."
                      : `للاستئناف، أعد اختيار الملف "${chunkSession.fileName}" ثم اضغط استئناف.`}
                  </span>
                  <button
                    type="button"
                    onClick={() => persistResumeSession(null)}
                    className="text-slate-500 hover:text-rose-600 font-bold underline"
                  >
                    إلغاء حالة الاستئناف
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="rounded-xl bg-indigo-50/60 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-800/60 px-3 py-2 text-[11px] text-indigo-900 dark:text-indigo-200">
            <strong>أعمدة الوسائط الاختيارية في ملف الاستيراد:</strong>{" "}
            <code className="font-mono">gallery_urls</code> (روابط صور http/https أو مسارات النظام مفصولة بفاصلة <code>,</code> أو <code>|</code> بحد أقصى 8 صور) و{" "}
            <code className="font-mono">short_video_url</code> (رابط فيديو واحد MP4/WebM ≤ 15 ثانية). يتم التحقق تلقائياً من الصيغة والحدود أثناء الفحص.
          </div>

          <SkuMediaBatchMatcher
            items={items.map((it) => ({ id: it.id, sku: it.sku, nameAr: it.nameAr }))}
            onUploadedAction={() => void loadControl(false)}
          />

          {importPreview && (
            <div className="rounded-xl bg-slate-50 dark:bg-slate-900/50 p-3 space-y-2.5 border border-slate-200 dark:border-slate-700">
              {importPreview.largeFileWarning && importPreview.warnings && importPreview.warnings.length > 0 && (
                <div className="rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 px-3 py-2 text-[11px] text-amber-900 dark:text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 mt-0.5" />
                  <div>{importPreview.warnings.join(" ")}</div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                <span className="px-2 py-0.5 rounded-md bg-slate-200/80 dark:bg-slate-800">
                  الإجمالي: {importPreview.totalRows}
                </span>
                <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                  + إنشاء جديد: {importPreview.diffSummary?.createCount ?? importPreview.validCount}
                </span>
                <span className="px-2 py-0.5 rounded-md bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300">
                  ~ تحديث موجود: {importPreview.diffSummary?.updateCount ?? 0}
                  {(importPreview.diffSummary?.reactivateCount ?? 0) > 0
                    ? ` (إعادة تفعيل ${importPreview.diffSummary?.reactivateCount})`
                    : ""}
                </span>
                {(importPreview.diffSummary?.conflictCount ?? 0) > 0 && (
                  <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                    ! تعارض / تكرار SKU أو باركود: {importPreview.diffSummary?.conflictCount}
                  </span>
                )}
                {(importPreview.diffSummary?.mediaValidationErrorCount ?? 0) > 0 && (
                  <span className="px-2 py-0.5 rounded-md bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300">
                    أخطاء وسائط: {importPreview.diffSummary?.mediaValidationErrorCount}
                  </span>
                )}
                <span className="px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300">
                  صفوف بها أخطاء: {importPreview.invalidCount}
                </span>
                {(importPreview.warningCount ?? 0) > 0 && (
                  <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                    تحذيرات (تسعير/وحدات/باركود فرعي): {importPreview.warningCount}
                  </span>
                )}
                {(importPreview.warningCount ?? 0) > 0 &&
                  (!importPreview.errors || importPreview.errors.length === 0) &&
                  importPreview.batchId && (
                    <button
                      type="button"
                      onClick={() =>
                        void downloadFromApi(
                          `/api/ops/inventory/import?batchId=${encodeURIComponent(importPreview.batchId!)}&download=errors&format=csv`,
                          "uas-catalog-import-warnings.csv"
                        )
                      }
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-200/80 dark:bg-amber-900/60 text-amber-900 dark:text-amber-100 font-bold"
                    >
                      <Download className="w-3 h-3" />
                      <span>تقرير التحذيرات (CSV)</span>
                    </button>
                  )}
              </div>

              {importPreview.previewValidRows && importPreview.previewValidRows.length > 0 && (
                <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
                  <table className="w-full text-right text-[11px] border-collapse">
                    <thead>
                      <tr className="bg-slate-100 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700">
                        <th className="px-2 py-1">صف</th>
                        <th className="px-2 py-1">SKU</th>
                        <th className="px-2 py-1">الصنف</th>
                        <th className="px-2 py-1">التغيير (Diff)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {importPreview.previewValidRows.slice(0, 12).map((row) => (
                        <tr key={`${row.rowNumber}-${row.sku}`}>
                          <td className="px-2 py-1 font-mono text-slate-400">
                            <bdi dir="ltr">{row.rowNumber}</bdi>
                          </td>
                          <td className="px-2 py-1 font-mono font-bold">
                            <bdi dir="ltr">{row.sku}</bdi>
                          </td>
                          <td className="px-2 py-1 truncate max-w-[180px]">{row.nameAr}</td>
                          <td className="px-2 py-1">
                            {row.diffAction === "UPDATE" ? (
                              <span className="text-sky-700 dark:text-sky-300 font-bold">
                                تحديث
                                {row.willReactivate ? " (إعادة تفعيل)" : ""}
                                {row.changedFields && row.changedFields.length > 0
                                  ? `: ${row.changedFields.slice(0, 3).map((c) => c.field).join("، ")}${row.changedFields.length > 3 ? "..." : ""}`
                                  : " (بدون تغيير حقول)"}
                              </span>
                            ) : (
                              <span className="text-emerald-700 dark:text-emerald-300 font-bold">إنشاء جديد</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {importPreview.errors && importPreview.errors.length > 0 && (
                <div className="space-y-2">
                  {groupedErrorSummary.length > 0 && (
                    <div
                      data-testid="catalog-import-error-groups"
                      className="rounded-lg bg-rose-50/80 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/70 p-2.5 space-y-1.5"
                    >
                      <div className="text-[11px] font-extrabold text-rose-900 dark:text-rose-200">
                        ملخص الأخطاء حسب السبب ({importPreview.errors.length} صف):
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {groupedErrorSummary.map((g) => (
                          <span
                            key={g.code}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 text-[11px] font-bold text-rose-800 dark:text-rose-200"
                          >
                            <span>{g.label}</span>
                            <bdi dir="ltr" className="font-mono text-rose-600 dark:text-rose-300">
                              ({g.count})
                            </bdi>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  <details className="rounded-lg border border-rose-200/70 dark:border-rose-900/60 bg-white/70 dark:bg-slate-950/40 p-2">
                    <summary className="cursor-pointer text-[11px] font-bold text-rose-700 dark:text-rose-300">
                      عرض عينة من الصفوف المتأثرة ({Math.min(12, importPreview.errors.length)} من {importPreview.errors.length})
                    </summary>
                    <div className="mt-1.5 space-y-1 max-h-40 overflow-y-auto text-[11px] text-rose-700 dark:text-rose-300">
                      {importPreview.errors.slice(0, 12).map((er) => (
                        <div key={`${er.rowNumber}-${er.sku}`}>
                          صف <bdi dir="ltr" className="font-mono">{er.rowNumber}</bdi> (
                          <bdi dir="ltr" className="font-mono">{er.sku || "بدون SKU"}</bdi>):{" "}
                          {er.messages.join(" — ")}
                        </div>
                      ))}
                    </div>
                  </details>
                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    {importPreview.batchId ? (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            void downloadFromApi(
                              `/api/ops/inventory/import?batchId=${encodeURIComponent(importPreview.batchId!)}&download=errors&format=csv`,
                              "uas-catalog-import-errors.csv"
                            )
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-200 font-bold"
                        >
                          <Download className="w-3 h-3" />
                          <span>تحميل تقرير الأخطاء (CSV)</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void downloadFromApi(
                              `/api/ops/inventory/import?batchId=${encodeURIComponent(importPreview.batchId!)}&download=errors&format=xlsx`,
                              "uas-catalog-import-errors.xlsx"
                            )
                          }
                          className="inline-flex items-center gap-1 underline font-bold text-rose-700 dark:text-rose-300"
                        >
                          <Download className="w-3 h-3" />
                          <span>تحميل تقرير الأخطاء (.xlsx)</span>
                        </button>
                      </>
                    ) : importPreview.errorReportCsvBase64 ? (
                      <button
                        type="button"
                        onClick={() =>
                          downloadBase64Csv(
                            importPreview.errorReportCsvBase64!,
                            "uas-catalog-import-errors.csv"
                          )
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-200 font-bold"
                      >
                        <Download className="w-3 h-3" />
                        <span>تحميل تقرير الأخطاء (CSV)</span>
                      </button>
                    ) : null}
                  </div>
                </div>
              )}
            </div>
          )}

          {(recentBatchHistory.length > 0 || importBatches.length > 0) && (
            <div className="rounded-xl bg-slate-50/80 dark:bg-slate-900/40 p-3 border border-slate-200 dark:border-slate-700 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[11px] font-black text-slate-700 dark:text-slate-300">
                  سجل دفعات الاستيراد الأخيرة (بيانات الفروقات والتدقيق والتراجع الآمن):
                </div>
                <span className="text-[10px] text-slate-400">
                  {importBatches.length} دفعة نشطة
                </span>
              </div>
              <div className="space-y-1.5 max-h-64 overflow-y-auto">
                {(recentBatchHistory.length > 0 ? recentBatchHistory : importBatches)
                  .slice(0, 8)
                  .map((b) => {
                    const statusMeta =
                      BATCH_STATUS_AR[b.status || "COMMITTED"] || BATCH_STATUS_AR.COMMITTED;
                    return (
                      <div
                        key={b.id}
                        className="rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                      >
                        <div className="space-y-0.5 min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono font-black text-indigo-700 dark:text-indigo-300">
                              {b.batchNumber}
                            </span>
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${statusMeta.cls}`}>
                              {statusMeta.label}
                            </span>
                            <span className="text-slate-600 dark:text-slate-300 font-bold truncate max-w-[180px]">
                              {b.fileName}
                            </span>
                            {b.chunkProgress?.chunked && (
                              <span className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 text-[10px] font-mono">
                                {b.chunkProgress.completedChunksCount}/{b.chunkProgress.totalChunks} دفعات × {b.chunkProgress.chunkSize}
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
                            <span>معتمد: {b.committedItems}</span>
                            {b.diffSummary && (
                              <>
                                <span className="text-emerald-600">+إنشاء: {b.diffSummary.createCount}</span>
                                <span className="text-sky-600">~تحديث: {b.diffSummary.updateCount}</span>
                              </>
                            )}
                            {(b.invalidRows ?? 0) > 0 && (
                              <span className="text-rose-600">أخطاء: {b.invalidRows}</span>
                            )}
                            {b.createdByName && <span>بواسطة: {b.createdByName}</span>}
                            <span className="font-mono">{formatIsoToDmyTime(b.createdAt)}</span>
                          </div>
                          {b.audit?.cleanedUpAt && (
                            <div className="text-[10px] text-slate-500">
                              سجل التراجع ({formatIsoToDmyTime(b.audit.cleanedUpAt)}
                              {b.audit.cleanedUpByName ? ` • ${b.audit.cleanedUpByName}` : ""}): حذف{" "}
                              {b.audit.cleanupDeletedCount ?? 0} • استعادة {b.audit.cleanupRestoredCount ?? 0} • أرشفة{" "}
                              {b.audit.cleanupArchivedCount ?? 0}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {b.hasErrors && (
                            <button
                              type="button"
                              onClick={() =>
                                void downloadFromApi(
                                  `/api/ops/inventory/import?batchId=${encodeURIComponent(b.id)}&download=errors&format=csv`,
                                  `${b.batchNumber}-errors.csv`
                                )
                              }
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-rose-300 text-rose-700 dark:text-rose-300 font-bold text-[10px]"
                            >
                              <Download className="w-3 h-3" />
                              <span>أخطاء CSV</span>
                            </button>
                          )}
                          {b.canRollback !== false &&
                            b.status !== "CLEANED_UP" &&
                            b.status !== "ROLLED_BACK" && (
                              <button
                                type="button"
                                onClick={() => {
                                  setCleanupBatchTarget({
                                    id: b.id,
                                    batchNumber: b.batchNumber,
                                    committedItems: b.committedItems,
                                    diffSummary: b.diffSummary
                                      ? {
                                          createCount: b.diffSummary.createCount,
                                          updateCount: b.diffSummary.updateCount,
                                        }
                                      : null,
                                  });
                                  setBulkDeleteModalOpen(true);
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-rose-300 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 hover:bg-rose-100 font-bold text-[10px]"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>تراجع / حذف الدفعة</span>
                              </button>
                            )}
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Full Commercial Item Creation Form */}
      {showCreateForm && (
        <form
          onSubmit={handleCreateFullItem}
          className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs"
        >
          <input id={`${formUid}-f4`} name="input_field_4" aria-label="اسم الصنف التجاري *"
            value={newNameAr}
            onChange={(e) => setNewNameAr(e.target.value)}
            required
            placeholder="اسم الصنف التجاري *"
            className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5"
          />
          <input id={`${formUid}-f5`} name="input_field_5" aria-label="SKU (تلقائي إذا ترك فارغاً)"
            value={newSku}
            onChange={(e) => setNewSku(e.target.value)}
            placeholder="SKU (تلقائي إذا ترك فارغاً)"
            className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5 font-mono"
          />
          <input id={`${formUid}-barcode`} name="input_field_barcode" aria-label="الباركود (اختياري)"
            value={newBarcode}
            onChange={(e) => setNewBarcode(e.target.value)}
            placeholder="الباركود (اختياري — يمنع التكرار)"
            className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5 font-mono"
          />
          <input id={`${formUid}-f6`} name="input_field_6" aria-label="العلامة التجارية / المصنع"
            value={newBrand}
            onChange={(e) => setNewBrand(e.target.value)}
            placeholder="العلامة التجارية / المصنع"
            className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5"
          />
          <input id={`${formUid}-f7`} name="input_field_7" aria-label="التصنيف (أو اكتب تصنيف مخصص)"
            value={newCategoryCustom}
            onChange={(e) => setNewCategoryCustom(e.target.value)}
            placeholder="التصنيف (أو اكتب تصنيف مخصص)"
            className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5"
          />
          <input id={`${formUid}-f8`} name="input_field_8" aria-label="الوحدة الأساسية (حبة / كجم)"
            value={newBaseUnitCustom}
            onChange={(e) => setNewBaseUnitCustom(e.target.value)}
            placeholder="الوحدة الأساسية (حبة / كجم)"
            className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5"
          />
          <div className="flex gap-1.5">
            <input id={`${formUid}-f9`} name="input_field_9" aria-label="وحدة الجملة (كرتون)"
              value={newPackLabel}
              onChange={(e) => setNewPackLabel(e.target.value)}
              placeholder="وحدة الجملة (كرتون)"
              className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5"
            />
            <input id={`${formUid}-f10`} name="number_field_10" aria-label="المعامل"
              type="number"
              min="1"
              step="any"
              value={newPackMultiplier}
              onChange={(e) => setNewPackMultiplier(e.target.value)}
              placeholder="المعامل"
              className="w-20 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5 font-mono"
            />
          </div>
          <input id={`${formUid}-f11`} name="number_field_11" aria-label="سعر الجملة للوحدة الكبرى"
            type="number"
            min="0"
            step="any"
            value={newBulkPrice}
            onChange={(e) => setNewBulkPrice(e.target.value)}
            placeholder="سعر الجملة للوحدة الكبرى"
            className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5 font-mono"
          />
          <input id={`${formUid}-f12`} name="number_field_12" aria-label="سعر التجزئة للوحدة الأساسية"
            type="number"
            min="0"
            step="any"
            value={newPartialPrice}
            onChange={(e) => setNewPartialPrice(e.target.value)}
            placeholder="سعر التجزئة للوحدة الأساسية"
            className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5 font-mono"
          />
          <input id={`${formUid}-f13`} name="number_field_13" aria-label="الرصيد الافتتاحي (أساسي)"
            type="number"
            min="0"
            step="any"
            value={newOpeningBaseQty}
            onChange={(e) => setNewOpeningBaseQty(e.target.value)}
            placeholder="الرصيد الافتتاحي (أساسي)"
            className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5 font-mono"
          />
          <div className="sm:col-span-3 flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-2">
              <ItemMediaControl
                size="sm"
                scopeKey={newSku || "new_item"}
                imageUrl={newImageUrl || null}
                itemName={newNameAr || "صنف تجاري جديد"}
                sku={newSku || undefined}
                canUpload
                onImageUpdated={(url) => setNewImageUrl(url)}
                onToast={onToast}
              />
              <span className="text-[11px] font-bold text-slate-500">
                صورة الصنف (انقر أو اسحب وأفلت صورة للرفع)
              </span>
            </div>
            <div className="w-full">
              <ItemMediaManager
                scopeKey={newSku || "new_item"}
                imageUrl={newImageUrl || null}
                mediaGallery={newMediaGallery}
                shortVideoUrl={newShortVideoUrl}
                videoPosterUrl={newVideoPosterUrl}
                videoDurationSec={newVideoDurationSec}
                onChange={(next) => {
                  setNewImageUrl(next.imageUrl || "");
                  setNewMediaGallery(next.mediaGallery);
                  setNewShortVideoUrl(next.shortVideoUrl);
                  setNewVideoPosterUrl(next.videoPosterUrl);
                  setNewVideoDurationSec(next.videoDurationSec);
                }}
                onToast={onToast}
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowCreateForm(false)} className="px-3 py-1.5 rounded-xl border text-xs">
                إلغاء
              </button>
              <button type="submit" className="px-4 py-1.5 rounded-xl accent-bg font-extrabold text-xs">
                حفظ وتجهيز البطاقة
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Per-Cell Quick-Edit Inventory Grid */}
      <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-700 overflow-x-auto">
        <table className="w-full text-right border-collapse text-xs">
          <thead>
            <tr className="border-b bg-slate-100 dark:bg-slate-800">
              <th className="p-2 w-8">
                <BulkTableHeaderCheckbox
                  visibleCount={ctrlBulk.visibleCount}
                  allVisibleSelected={ctrlBulk.allVisibleSelected}
                  someVisibleSelected={ctrlBulk.someVisibleSelected}
                  onToggleAllVisible={ctrlBulk.toggleAllVisible}
                  testId="catalog-control-select-all"
                />
              </th>
              <th className="p-2">الصنف / SKU</th>
              <th className="p-2">الأرصدة (الفعلي / المحجوز / المتاح)</th>
              <th className="p-2">سعر الجملة</th>
              <th className="p-2">سعر التجزئة</th>
              <th className="p-2">الحد الأدنى</th>
              <th className="p-2">حد الطلب</th>
              <th className="p-2">العروض</th>
              <th className="p-2">الحالة</th>
              <th className="p-2">تحكم</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
            {pagedVisibleItems.map((item, __idx0) => {
              const renderEditableNum = (
                field: "wholesalePrice" | "retailPrice" | "minOrderQty" | "minStockAlert",
                currentVal: number
              ) => {
                const isEd = editingCell?.itemId === item.id && editingCell.field === field;
                if (isEd) {
                  return (
                    <input id={`${formUid}-f14-${__idx0}`} name={`number_field_14_${__idx0}`} aria-label="إدخال قيمة رقمية"
                      autoFocus
                      type="number"
                      step="any"
                      value={editingCell.draftValue}
                      onChange={(e) =>
                        setEditingCell({ ...editingCell, draftValue: e.target.value })
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          void commitInlineCell(item.id, field, Number(editingCell.draftValue));
                        } else if (e.key === "Escape") {
                          setEditingCell(null);
                        }
                      }}
                      onBlur={() => setEditingCell(null)}
                      className="w-20 rounded border border-emerald-500 bg-white dark:bg-slate-900 px-1.5 py-0.5 font-mono text-xs"
                    />
                  );
                }
                return (
                  <button
                    type="button"
                    title="انقر نقراً مزدوجاً للتعديل الفوري"
                    onDoubleClick={() =>
                      setEditingCell({
                        itemId: item.id,
                        field,
                        draftValue: String(currentVal),
                      })
                    }
                    className="font-mono font-bold hover:underline cursor-pointer px-1.5 py-0.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <bdi dir="ltr">{fmtNum(currentVal)}</bdi>
                  </button>
                );
              };

              return (
                <tr
                  key={item.id}
                  className={`hover:bg-slate-50/60 dark:hover:bg-slate-800/30 ${ctrlBulk.isSelected(item.id) ? "bg-emerald-50/50 dark:bg-emerald-950/20" : ""
                    }`}
                >
                  <td className="p-2">
                    <BulkRowCheckbox
                      rowId={item.id}
                      label={item.nameAr}
                      checked={ctrlBulk.isSelected(item.id)}
                      onToggle={ctrlBulk.toggleOne}
                      uidPrefix={`${formUid}-ctrl`}
                    />
                  </td>
                  <td className="p-2">
                    <div className="flex items-center gap-2.5">
                      <ItemMediaControl
                        size="sm"
                        itemId={item.id}
                        imageUrl={item.imageUrl}
                        mediaGallery={item.mediaGallery}
                        shortVideoUrl={item.shortVideoUrl}
                        videoPosterUrl={item.videoPosterUrl}
                        videoDurationSec={item.videoDurationSec}
                        itemName={item.nameAr}
                        sku={item.sku}
                        categoryLabel={item.category?.nameAr || undefined}
                        unitLabel={item.baseUnit?.nameAr || undefined}
                        stockLabel={item.compoundBreakdown}
                        priceLabel={
                          Number(item.wholesalePrice || 0) > 0
                            ? `جملة: ${fmtNum(Number(item.wholesalePrice))}`
                            : undefined
                        }
                        secondaryPriceLabel={
                          Number(item.retailPrice || 0) > 0
                            ? `تجزئة: ${fmtNum(Number(item.retailPrice))}`
                            : undefined
                        }
                        canUpload
                        onImageUpdated={(url) => {
                          setItems((prev) =>
                            prev.map((x) => (x.id === item.id ? { ...x, imageUrl: url } : x))
                          );
                          setDrawerItem((prev) =>
                            prev && prev.id === item.id ? { ...prev, imageUrl: url } : prev
                          );
                        }}
                        onToast={onToast}
                      />
                      <div>
                        <button
                          type="button"
                          onClick={() => void openItemDrawer(item.id, "stock")}
                          className="text-right font-extrabold text-emerald-700 dark:text-emerald-300 hover:underline"
                        >
                          {item.nameAr}
                        </button>
                        <div className="text-[10px] text-slate-400 font-mono">
                          {item.sku} {item.brand ? `• ${item.brand}` : ""}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="p-2">
                    <button
                      type="button"
                      onClick={() => void openItemDrawer(item.id, "stock")}
                      className="text-right space-y-0.5"
                    >
                      <div className="font-bold text-[11px]">{item.compoundBreakdown}</div>
                      <div className="text-[10px] font-mono text-slate-500">
                        فعلي: {fmtNum(item.onHandBaseQty)} | محجوز: {fmtNum(item.reservedBaseQty)} | متاح:{" "}
                        <strong className="text-emerald-600">{fmtNum(item.availableBaseQty)}</strong>
                      </div>
                    </button>
                  </td>
                  <td className="p-2">{renderEditableNum("wholesalePrice", Number(item.wholesalePrice || 0))}</td>
                  <td className="p-2">{renderEditableNum("retailPrice", Number(item.retailPrice || 0))}</td>
                  <td className="p-2">{renderEditableNum("minOrderQty", Number(item.minOrderQty || 1))}</td>
                  <td className="p-2">{renderEditableNum("minStockAlert", Number(item.minStockAlert || 0))}</td>
                  <td className="p-2">
                    <button
                      type="button"
                      onClick={() => void commitInlineCell(item.id, "offerToggle", !item.hasActiveOffer)}
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${item.hasActiveOffer
                        ? "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                        : "bg-slate-100 text-slate-500 dark:bg-slate-800"
                        }`}
                    >
                      {item.hasActiveOffer ? "عرض مفعل" : "تفعيل عرض"}
                    </button>
                  </td>
                  <td className="p-2">
                    <select id={`${formUid}-f15-${__idx0}`} name={`select_field_15_${__idx0}`} aria-label="اختيار قيمة"
                      value={item.status || "ACTIVE"}
                      onChange={(e) => void commitInlineCell(item.id, "status", e.target.value)}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-1.5 py-0.5 text-[11px] font-bold"
                    >
                      {Object.entries(ITEM_STATUS_AR).map(([k, label]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="p-2">
                    <ActionOverflowMenu
                      size="xs"
                      items={[
                        {
                          id: "stock",
                          label: "أرصدة المخازن والتحويل",
                          icon: <Boxes className="w-3.5 h-3.5" />,
                          skipConfirm: true,
                          onClick: () => void openItemDrawer(item.id, "stock"),
                        },
                        {
                          id: "options",
                          label: "مصفوفة الخيارات والوحدات",
                          icon: <Layers className="w-3.5 h-3.5" />,
                          skipConfirm: true,
                          onClick: () => void openItemDrawer(item.id, "options"),
                        },
                        {
                          id: "offers",
                          label: "العروض الخاصة وشرائح العملاء",
                          icon: <Tag className="w-3.5 h-3.5" />,
                          skipConfirm: true,
                          onClick: () => void openItemDrawer(item.id, "offers"),
                        },
                        {
                          id: "pause",
                          label: "إيقاف الصنف مؤقتاً",
                          tone: "warning",
                          confirmTitle: "تأكيد إيقاف الصنف",
                          confirmMessage: `هل تريد إيقاف بيع الصنف "${item.nameAr}" مؤقتاً؟`,
                          onClick: () => void commitInlineCell(item.id, "status", "PAUSED"),
                        },
                      ]}
                    />
                  </td>
                </tr>
              );
            })}
            {visibleItems.length === 0 && (
              <tr>
                <td colSpan={10} className="p-6 text-center text-slate-400">
                  لا توجد أصناف مطابقة بعد — استخدم استيراد Excel أو زر &quot;+ صنف تجاري شامل&quot;.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {totalTablePages > 1 && (
          <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-slate-500 font-bold">
              عرض {(safeTablePage - 1) * TABLE_PAGE_SIZE + 1}–{Math.min(safeTablePage * TABLE_PAGE_SIZE, visibleItems.length)} من إجمالي {visibleItems.length.toLocaleString("en-US")} صنف (تحديد الكل يشمل كافة الصفحات)
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={safeTablePage <= 1}
                onClick={() => setTablePage(Math.max(1, safeTablePage - 1))}
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold disabled:opacity-40"
              >
                السابق
              </button>
              <span className="px-2 font-mono font-bold">
                {safeTablePage} / {totalTablePages}
              </span>
              <button
                type="button"
                disabled={safeTablePage >= totalTablePages}
                onClick={() => setTablePage(Math.min(totalTablePages, safeTablePage + 1))}
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold disabled:opacity-40"
              >
                التالي
              </button>
            </div>
          </div>
        )}
      </div>

      <StickyBulkActionBar
        selectedCount={ctrlBulk.selectedCount}
        onClearSelection={ctrlBulk.clearSelection}
        busy={bulkCtrlBusy}
        itemLabelPlural="صنف"
        testId="catalog-control-sticky-bulk-bar"
        actions={[
          {
            id: "ctrl-pub",
            label: "نشر المحدد للعملاء",
            tone: "primary",
            icon: <Send className="w-3.5 h-3.5" />,
            onClick: () => handleBulkControlAction("PUBLISH_PORTAL"),
          },
          {
            id: "ctrl-unpub",
            label: "إيقاف النشر للمحدد",
            tone: "warning",
            icon: <EyeOff className="w-3.5 h-3.5" />,
            onClick: () => handleBulkControlAction("UNPUBLISH_PORTAL"),
          },
          {
            id: "ctrl-active",
            label: "تفعيل المحدد",
            tone: "secondary",
            onClick: () => handleBulkControlAction("SET_STATUS", "ACTIVE"),
          },
          {
            id: "ctrl-pause",
            label: "إيقاف مؤقت للمحدد",
            tone: "warning",
            onClick: () => handleBulkControlAction("SET_STATUS", "PAUSED"),
          },
          {
            id: "ctrl-csv",
            label: "تصدير المحدد (CSV)",
            tone: "secondary",
            icon: <Download className="w-3.5 h-3.5" />,
            onClick: handleBulkExportControlCsv,
          },
          {
            id: "ctrl-delete",
            label: "حذف المحدد",
            tone: "danger",
            icon: <Trash2 className="w-3.5 h-3.5" />,
            testId: "control-bulk-delete-btn",
            onClick: () => {
              setCleanupBatchTarget(null);
              setBulkDeleteModalOpen(true);
            },
          },
        ]}
      />

      <CatalogBulkDeleteModal
        open={bulkDeleteModalOpen}
        onClose={() => {
          setBulkDeleteModalOpen(false);
          setCleanupBatchTarget(null);
        }}
        items={
          cleanupBatchTarget
            ? Array.from({ length: cleanupBatchTarget.committedItems }).map((_, idx) => ({
              id: `${cleanupBatchTarget.id}-${idx}`,
              sku: cleanupBatchTarget.batchNumber,
              nameAr: `صنف ضمن دفعة ${cleanupBatchTarget.batchNumber}`,
            }))
            : visibleItems
              .filter((i) => ctrlBulk.selectedSet.has(i.id))
              .map((i) => ({ id: i.id, sku: i.sku, nameAr: i.nameAr }))
        }
        batchLabel={cleanupBatchTarget ? cleanupBatchTarget.batchNumber : null}
        batchDiffSummary={cleanupBatchTarget ? cleanupBatchTarget.diffSummary : null}
        loading={bulkCtrlBusy}
        onConfirm={handleConfirmBulkDelete}
      />

      {/* Per-Item Rich Control Drawer */}
      <SlideOverDrawer
        open={Boolean(drawerItem)}
        onClose={() => setDrawerItem(null)}
        title={drawerItem ? `بطاقة التحكم الشاملة: ${drawerItem.nameAr}` : ""}
        subtitle={drawerItem ? `${drawerItem.sku} • ${drawerItem.compoundBreakdown}` : ""}
        size="xl"
      >
        {drawerItem && (
          <div dir="rtl" className="space-y-4 text-xs pb-10">
            <div className="flex items-center justify-between gap-3 p-3 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/50">
              <div className="flex items-center gap-3 min-w-0">
                <ItemMediaControl
                  size="lg"
                  itemId={drawerItem.id}
                  imageUrl={drawerItem.imageUrl}
                  mediaGallery={drawerItem.mediaGallery}
                  shortVideoUrl={drawerItem.shortVideoUrl}
                  videoPosterUrl={drawerItem.videoPosterUrl}
                  videoDurationSec={drawerItem.videoDurationSec}
                  itemName={drawerItem.nameAr}
                  sku={drawerItem.sku}
                  categoryLabel={drawerItem.category?.nameAr || undefined}
                  unitLabel={drawerItem.baseUnit?.nameAr || undefined}
                  stockLabel={drawerItem.compoundBreakdown}
                  priceLabel={`جملة: ${fmtNum(Number(drawerItem.wholesalePrice || 0))}`}
                  secondaryPriceLabel={`تجزئة: ${fmtNum(Number(drawerItem.retailPrice || 0))}`}
                  canUpload
                  onImageUpdated={(url) => {
                    setDrawerItem((prev) => (prev ? { ...prev, imageUrl: url } : prev));
                    setItems((prev) =>
                      prev.map((x) => (x.id === drawerItem.id ? { ...x, imageUrl: url } : x))
                    );
                  }}
                  onToast={onToast}
                />
                <div className="min-w-0 space-y-0.5">
                  <div className="font-black text-sm text-slate-900 dark:text-slate-100 truncate">
                    {drawerItem.nameAr}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500">
                    {drawerItem.sku} • {drawerItem.compoundBreakdown}
                  </div>
                  <div className="text-[10px] text-slate-400">
                    انقر على الصورة للمعاينة الكاملة أو التنزيل أو الاستبدال الفوري
                  </div>
                </div>
              </div>
            </div>

            <ItemMediaManager
              itemId={drawerItem.id}
              scopeKey={drawerItem.sku}
              imageUrl={drawerItem.imageUrl}
              mediaGallery={drawerItem.mediaGallery || []}
              shortVideoUrl={drawerItem.shortVideoUrl}
              videoPosterUrl={drawerItem.videoPosterUrl}
              videoDurationSec={drawerItem.videoDurationSec}
              onChange={(next) => {
                setDrawerItem((prev) =>
                  prev
                    ? {
                        ...prev,
                        imageUrl: next.imageUrl,
                        mediaGallery: next.mediaGallery,
                        shortVideoUrl: next.shortVideoUrl,
                        videoPosterUrl: next.videoPosterUrl,
                        videoDurationSec: next.videoDurationSec,
                      }
                    : prev
                );
                setItems((prev) =>
                  prev.map((x) =>
                    x.id === drawerItem.id
                      ? {
                          ...x,
                          imageUrl: next.imageUrl,
                          mediaGallery: next.mediaGallery,
                          shortVideoUrl: next.shortVideoUrl,
                          videoPosterUrl: next.videoPosterUrl,
                          videoDurationSec: next.videoDurationSec,
                        }
                      : x
                  )
                );
              }}
              onToast={onToast}
            />

            <div className="flex flex-wrap gap-1.5 border-b border-slate-200 dark:border-slate-700 pb-2">
              {[
                { id: "stock", label: "الأرصدة والمخازن", icon: <Boxes className="w-3.5 h-3.5" /> },
                { id: "options", label: "الخيارات المتعددة والوحدات", icon: <Layers className="w-3.5 h-3.5" /> },
                { id: "offers", label: "العروض الخاصة وشرائح العملاء", icon: <Sparkles className="w-3.5 h-3.5" /> },
                { id: "ledger", label: "حركة الصنف", icon: <Check className="w-3.5 h-3.5" /> },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setDrawerTab(t.id as typeof drawerTab)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-bold ${drawerTab === t.id
                    ? "accent-bg"
                    : "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                    }`}
                >
                  {t.icon}
                  <span>{t.label}</span>
                </button>
              ))}
            </div>

            {drawerTab === "stock" && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {[
                    { label: "الرصيد الفعلي", value: drawerItem.onHandBaseQty },
                    { label: "المحجوز للطلبات", value: drawerItem.reservedBaseQty },
                    { label: "قيد التجهيز للشحن", value: drawerItem.outboundStagedBaseQty },
                    { label: "المتاح للبيع (ATP)", value: drawerItem.availableBaseQty },
                  ].map((stat) => (
                    <div
                      key={stat.label}
                      className="rounded-xl border border-slate-200 dark:border-slate-700 p-2.5"
                    >
                      <div className="text-[10px] text-slate-500">{stat.label}</div>
                      <div className="text-sm font-black font-mono mt-0.5">{fmtNum(stat.value)}</div>
                    </div>
                  ))}
                </div>

                <form
                  onSubmit={handleDrawerBucketSubmit}
                  className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 grid grid-cols-1 sm:grid-cols-2 gap-2"
                >
                  <select id={`${formUid}-f16`} name="select_field_16" aria-label="اختيار قيمة"
                    value={bucketOp}
                    onChange={(e) => setBucketOp(e.target.value as typeof bucketOp)}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                  >
                    <option value="RECEIVE">استلام / إضافة رصيد</option>
                    <option value="ADJUST">تسوية كمية (+ / -)</option>
                    <option value="RESERVE">حجز كمية لطلب</option>
                    <option value="TRANSFER">تحويل بين المستودعات</option>
                  </select>
                  <select id={`${formUid}-f17`} name="select_field_17" aria-label="اختيار قيمة"
                    value={bucketWhId}
                    onChange={(e) => setBucketWhId(e.target.value)}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                  >
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.nameAr}
                      </option>
                    ))}
                  </select>
                  {bucketOp === "TRANSFER" && (
                    <select id={`${formUid}-f18`} name="select_field_18" aria-label="اختيار قيمة"
                      value={bucketToWhId}
                      onChange={(e) => setBucketToWhId(e.target.value)}
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                    >
                      <option value="">إلى مستودع...</option>
                      {warehouses
                        .filter((w) => w.id !== bucketWhId)
                        .map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.nameAr}
                          </option>
                        ))}
                    </select>
                  )}
                  <input id={`${formUid}-f19`} name="number_field_19" aria-label="الكمية الأساسية"
                    type="number"
                    step="any"
                    value={bucketQty}
                    onChange={(e) => setBucketQty(e.target.value)}
                    placeholder="الكمية الأساسية"
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 font-mono"
                  />
                  <input id={`${formUid}-f20`} name="input_field_20" aria-label="ملاحظة الحركة"
                    value={bucketNote}
                    onChange={(e) => setBucketNote(e.target.value)}
                    placeholder="ملاحظة الحركة"
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5"
                  />
                  <div className="sm:col-span-2 flex justify-end">
                    <button type="submit" className="px-4 py-1.5 rounded-xl accent-bg font-extrabold">
                      تنفيذ الحركة على الرصيد
                    </button>
                  </div>
                </form>
              </div>
            )}

            {drawerTab === "options" && (
              <div className="space-y-3">
                <form
                  onSubmit={handleDrawerSaveOptions}
                  className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <select id={`${formUid}-f21`} name="select_field_21" aria-label="اختيار قيمة"
                      value={optGroupName}
                      onChange={(e) => setOptGroupName(e.target.value)}
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                    >
                      <option value="النكهة / الصنف">النكهة / الصنف</option>
                      <option value="الحجم / الوزن">الحجم / الوزن</option>
                      <option value="الدرجة">الدرجة</option>
                      <option value="أخرى / مخصص">أخرى / مخصص</option>
                    </select>
                    {optGroupName === "أخرى / مخصص" && (
                      <input id={`${formUid}-f22`} name="input_field_22" aria-label="اسم مجموعة الخيارات المخصصة"
                        value={optCustomGroupName}
                        onChange={(e) => setOptCustomGroupName(e.target.value)}
                        placeholder="اسم مجموعة الخيارات المخصصة"
                        className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5"
                      />
                    )}
                  </div>
                  <input id={`${formUid}-f23`} name="input_field_23" aria-label="قيم الخيارات مفصولة بفاصلة (مثال: صغير، وسط، عائلي)"
                    value={optValuesCsv}
                    onChange={(e) => setOptValuesCsv(e.target.value)}
                    placeholder="قيم الخيارات مفصولة بفاصلة (مثال: صغير، وسط، عائلي)"
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5"
                  />
                  <button type="submit" className="px-4 py-1.5 rounded-xl accent-bg font-extrabold">
                    حفظ مجموعة الخيارات
                  </button>
                </form>

                {(drawerItem.conversions || []).length > 0 && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-1.5">
                    <div className="font-bold">وحدات التعبئة المرتبطة:</div>
                    {drawerItem.conversions!.map((c) => (
                      <div key={c.id} className="flex justify-between font-mono text-[11px]">
                        <span>
                          {c.unitName || c.customUnitLabel || c.unit?.nameAr} (×{fmtNum(Number(c.multiplierToBase ?? c.factorToBase))})
                        </span>
                        <span>
                          جملة: {fmtNum(Number(c.bulkUnitPrice ?? 0))} | تجزئة: {fmtNum(Number(c.partialUnitPrice ?? 0))}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {drawerTab === "offers" && (
              <div className="space-y-3">
                <form
                  onSubmit={handleDrawerAddOffer}
                  className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 grid grid-cols-1 sm:grid-cols-2 gap-2"
                >
                  <input id={`${formUid}-f24`} name="input_field_24" aria-label="عنوان العرض الخاص *"
                    value={offerTitle}
                    onChange={(e) => setOfferTitle(e.target.value)}
                    required
                    placeholder="عنوان العرض الخاص *"
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5"
                  />
                  <select id={`${formUid}-f25`} name="select_field_25" aria-label="اختيار قيمة"
                    value={offerType}
                    onChange={(e) => setOfferType(e.target.value as typeof offerType)}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                  >
                    <option value="PERCENTAGE">نسبة خصم %</option>
                    <option value="BUY_X_GET_Y">بونص (اشترِ X واحصل على Y)</option>
                    <option value="CLIENT_TIER">تسعير شريحة عميل</option>
                  </select>
                  {offerType === "BUY_X_GET_Y" ? (
                    <>
                      <input id={`${formUid}-f26`} name="number_field_26" aria-label="الكمية الأساسية (X)"
                        type="number"
                        value={offerBuyQty}
                        onChange={(e) => setOfferBuyQty(e.target.value)}
                        placeholder="الكمية الأساسية (X)"
                        className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 font-mono"
                      />
                      <input id={`${formUid}-f27`} name="number_field_27" aria-label="كمية البونص المجانية (Y)"
                        type="number"
                        value={offerBonusQty}
                        onChange={(e) => setOfferBonusQty(e.target.value)}
                        placeholder="كمية البونص المجانية (Y)"
                        className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 font-mono"
                      />
                    </>
                  ) : (
                    <input id={`${formUid}-f28`} name="number_field_28" aria-label="نسبة الخصم %"
                      type="number"
                      step="any"
                      value={offerDiscountPct}
                      onChange={(e) => setOfferDiscountPct(e.target.value)}
                      placeholder="نسبة الخصم %"
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 font-mono"
                    />
                  )}
                  {offerType === "CLIENT_TIER" && (
                    <input id={`${formUid}-f29`} name="input_field_29" aria-label="شريحة العميل (مثال: VIP)"
                      value={offerClientTier}
                      onChange={(e) => setOfferClientTier(e.target.value)}
                      placeholder="شريحة العميل (مثال: VIP)"
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5"
                    />
                  )}
                  <div className="sm:col-span-2 flex justify-end">
                    <button type="submit" className="px-4 py-1.5 rounded-xl accent-bg font-extrabold">
                      + إضافة العرض الخاص
                    </button>
                  </div>
                </form>

                <div className="space-y-1.5">
                  {(drawerItem.specialOffers || []).map((o) => (
                    <div
                      key={o.id}
                      className="flex items-center justify-between rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2"
                    >
                      <div>
                        <span className="font-bold">{o.titleAr}</span>{" "}
                        <span className="text-[10px] text-slate-400">({o.offerType})</span>
                      </div>
                      <span className="font-bold text-emerald-600">{o.isActive ? "مفعل" : "موقوف"}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {drawerTab === "ledger" && (
              <div className="space-y-1.5">
                {(drawerItem.movements || []).map((m) => (
                  <div
                    key={m.id}
                    className="flex items-center justify-between rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2"
                  >
                    <div>
                      <span className="font-bold">{m.movementType}</span> — {m.warehouse?.nameAr || "—"}
                      <div className="text-[10px] text-slate-400">{m.notes || "—"}</div>
                    </div>
                    <div className="text-left font-mono">
                      <div className="font-bold">{fmtNum(Number(m.baseQtyDelta))}</div>
                      <div className="text-[10px] text-slate-400">{formatIsoToDmyTime(m.createdAt)}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </SlideOverDrawer>
    </section>
  );
}
