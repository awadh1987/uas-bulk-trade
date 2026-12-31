"use client";

import { useConfirmAction } from "@/components/ui/useConfirmAction";

import { CostCenterSelector } from "@/components/CostCenterSelector";
import { SaveDraftButton } from "@/components/SaveDraftButton";

import React, { useId, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  clearIntentIdempotencyKey,
  getIntentIdempotencyKey,
} from "@/lib/idempotencyClient";
import { Archive, ArrowDownUp, Boxes, Download, EyeOff, ImagePlus, Layers, MapPin, Pencil, Plus, RefreshCw, RotateCcw, Send, Trash2 } from "lucide-react";
import {
  getStoredSessionToken,
  getStoredTenantId,
  getStoredTenantSlug,
  isNativeAndroid,
  safeFetchJson,
} from "@/lib/apiClient";
import { extractSubdomainSlugFromHost } from "@/lib/tenant/tenantSlug";
import { fmtNum } from "@/lib/formulas";
import { useActiveWarehouseScope } from "@/hooks/useActiveWarehouseScope";
import { ActionOverflowMenu } from "@/components/ActionOverflowMenu";
import {
  BulkRowCheckbox,
  BulkTableHeaderCheckbox,
  StickyBulkActionBar,
  useBulkSelection,
} from "@/components/BulkSelectionActionBar";
import { formatIsoToDmyTime, formatRefreshTimestamp } from "@/lib/uiFormatters";
import { filterOutSyntheticTestRecords, isSyntheticTestRecord } from "@/lib/testRecordHygiene";
import { CatalogBulkDeleteModal } from "@/components/CatalogBulkDeleteModal";
import { ItemMediaControl } from "@/components/ItemMediaControl";
import { ItemMediaManager, SkuMediaBatchMatcher } from "@/components/ItemMediaManager";
import type { ItemMediaEntry } from "@/lib/itemMediaTypes";

interface UomRecord {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  isBaseDefault: boolean;
  isCustom: boolean;
}

interface CategoryRecord {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  isCustom: boolean;
}

interface WarehouseRecord {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  isDefault: boolean;
  isCustom: boolean;
  isActive?: boolean;
  archivedAt?: string | null;
}

interface ConversionRowDraft {
  unitId: string;
  customUnitLabel: string;
  factorToBase: string;
  barcode: string;
  sellPrice: string;
  isDefaultSalesUnit: boolean;
  isDefaultPurchaseUnit: boolean;
}

interface InventoryItemRecord {
  id: string;
  sku: string;
  barcode?: string | null;
  nameAr: string;
  nameEn: string;
  itemType: string;
  sectorType?: string;
  grade?: string | null;
  origin?: string | null;
  producerCompany?: string | null;
  countryOfOrigin?: string | null;
  productionDate?: string | null;
  expiryDate?: string | null;
  imageUrl?: string | null;
  mediaGallery?: ItemMediaEntry[];
  shortVideoUrl?: string | null;
  videoPosterUrl?: string | null;
  videoDurationSec?: number | null;
  whZone?: string | null;
  zoneLocation?: string | null;
  zoneBin?: string | null;
  locationPath?: string;
  expirySummary?: {
    status: "NO_EXPIRY" | "FRESH" | "NEAR_EXPIRY" | "EXPIRED";
    daysRemaining: number | null;
    nearestExpiresAt: string | null;
    expiredCount: number;
    nearExpiryCount: number;
  };
  openLots?: Array<{
    id: string;
    lotNumber: string;
    batchCode?: string | null;
    expiresAt?: string | null;
    expiryStatus: string;
    daysRemaining: number | null;
    locationPath?: string;
    currentQuantity: number;
  }>;
  purchasePrice: number;
  dispatchCost?: number;
  taxRate?: number;
  wholesalePrice: number;
  retailPrice: number;
  minSellPrice: number;
  baseUnitId: string;
  baseUnit?: UomRecord;
  category?: CategoryRecord | null;
  defaultWarehouse?: WarehouseRecord | null;
  conversions?: Array<{
    id: string;
    unitId: string;
    customUnitLabel?: string | null;
    factorToBase: number;
    sellPrice?: number | null;
    unit?: UomRecord;
  }>;
  totalBaseQty?: number;
  compoundBreakdown?: string;
  isActive?: boolean;
  archivedAt?: string | null;
}

interface StockMovementRecord {
  id: string;
  movementType: string;
  direction?: "INBOUND" | "OUTBOUND";
  directionLabelAr?: string;
  enteredQty: number;
  factorToBase: number;
  baseQtyDelta: number;
  unitCostBase: number;
  referenceId?: string | null;
  notes?: string | null;
  createdAt: string;
  createdAtDisplay?: string;
  item?: { id: string; sku: string; nameAr: string; imageUrl?: string | null; sectorType?: string; baseUnit?: { nameAr: string } };
  warehouse?: { id: string; nameAr: string };
  enteredUnit?: { id: string; nameAr: string };
}

interface MultiUnitInventoryPanelProps {
  lang?: "ar" | "en";
  sectorFilter?: "HARVEST" | "COMMERCIAL";
  readOnly?: boolean;
  onRefreshState?: () => Promise<void>;
  onToast?: (msg: string) => void;
}

export function MultiUnitInventoryPanel({
  lang = "ar",
  sectorFilter,
  readOnly = false,
  onRefreshState,
  onToast,
}: MultiUnitInventoryPanelProps) {
  const formUid = useId();
  const isAr = lang === "ar";
  const notify = useCallback((msg: string) => onToast?.(msg), [onToast]);

  const [units, setUnits] = useState<UomRecord[]>([]);
  const [categories, setCategories] = useState<CategoryRecord[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseRecord[]>([]);
  const [items, setItems] = useState<InventoryItemRecord[]>([]);
  const [movements, setMovements] = useState<StockMovementRecord[]>([]);
  const [loading, setLoading] = useState(false);

  // Item Master Form State (every selector has "OTHER" custom inline option)
  const [showItemForm, setShowItemForm] = useState(false);
  const [showBulkImport, setShowBulkImport] = useState(false);
  const [bulkImportText, setBulkImportText] = useState("");
  const [importingBulk, setImportingBulk] = useState(false);
  const [itemSectorType, setItemSectorType] = useState<"HARVEST" | "COMMERCIAL">("COMMERCIAL");
  const [sku, setSku] = useState("");
  const [barcode, setBarcode] = useState("");
  const [nameAr, setNameAr] = useState("");
  const [nameEn, setNameEn] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [customCategoryName, setCustomCategoryName] = useState("");
  const [itemType, setItemType] = useState("STOCKABLE");
  const [customItemType, setCustomItemType] = useState("");
  const { confirmAction, confirmDialog } = useConfirmAction("rtl");
  const [grade, setGrade] = useState("درجة أولى");
  const [customGrade, setCustomGrade] = useState("");
  const [origin, setOrigin] = useState("محلي");
  const [customOrigin, setCustomOrigin] = useState("");
  const [producerCompany, setProducerCompany] = useState("");
  const [countryOfOrigin, setCountryOfOrigin] = useState("");
  const [productionDate, setProductionDate] = useState("");
  const [expiryDate, setExpiryDate] = useState("");
  const [baseUnitId, setBaseUnitId] = useState("");
  const [customBaseUnitName, setCustomBaseUnitName] = useState("");
  const [defaultWarehouseId, setDefaultWarehouseId] = useState("");
  const [customWarehouseName, setCustomWarehouseName] = useState("");
  const [whZone, setWhZone] = useState("");
  const [zoneLocation, setZoneLocation] = useState("");
  const [zoneBin, setZoneBin] = useState("");
  const [itemImageUrl, setItemImageUrl] = useState("");
  const [itemMediaGallery, setItemMediaGallery] = useState<ItemMediaEntry[]>([]);
  const [itemShortVideoUrl, setItemShortVideoUrl] = useState<string | null>(null);
  const [itemVideoPosterUrl, setItemVideoPosterUrl] = useState<string | null>(null);
  const [itemVideoDurationSec, setItemVideoDurationSec] = useState<number | null>(null);
  const [uploadingItemImage, setUploadingItemImage] = useState(false);
  const [openingQty, setOpeningQty] = useState("");
  const [purchasePrice, setPurchasePrice] = useState("");
  const [dispatchCost, setDispatchCost] = useState("");
  const [taxRate, setTaxRate] = useState("");
  const [wholesalePrice, setWholesalePrice] = useState("");
  const [retailPrice, setRetailPrice] = useState("");
  const [conversions, setConversions] = useState<ConversionRowDraft[]>([]);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [savingItem, setSavingItem] = useState(false);

  // Quick Multi-Unit Stock Movement State
  const [movItemId, setMovItemId] = useState("");
  const [movWarehouseId, setMovWarehouseId] = useState("");
  const handleGlobalWarehouseChange = useCallback((nextWh: string) => {
    if (nextWh !== "ALL") {
      setMovWarehouseId(nextWh);
    }
  }, []);
  useActiveWarehouseScope(handleGlobalWarehouseChange);
  const [movCustomWarehouse, setMovCustomWarehouse] = useState("");
  const [movType, setMovType] = useState("PURCHASE_IN");
  const [movUnitId, setMovUnitId] = useState("");
  const [movCustomUnitLabel, setMovCustomUnitLabel] = useState("");
  const [movCustomFactor, setMovCustomFactor] = useState("1");
  const [movQty, setMovQty] = useState("");
  const [movUnitCost, setMovUnitCost] = useState("");
  const [movReference, setMovReference] = useState("");
  const [movNotes, setMovNotes] = useState("");
  const [movCostCenterId, setMovCostCenterId] = useState("");
  const [movBatchCode, setMovBatchCode] = useState("");
  const [movExpiresAt, setMovExpiresAt] = useState("");
  const [movWhZone, setMovWhZone] = useState("");
  const [movZoneLocation, setMovZoneLocation] = useState("");
  const [movZoneBin, setMovZoneBin] = useState("");
  const [movShipmentRef, setMovShipmentRef] = useState("");
  const [movDeliveryNoteRef, setMovDeliveryNoteRef] = useState("");
  const [movOrderedQty, setMovOrderedQty] = useState("");
  const [movImageUrl, setMovImageUrl] = useState("");
  const [uploadingMovImage, setUploadingMovImage] = useState(false);
  const [zoneFilter, setZoneFilter] = useState("ALL");
  const [expiryFilter, setExpiryFilter] = useState("ALL");
  const [savingMov, setSavingMov] = useState(false);
  const movIntentKeysRef = useRef(new Map<string, string>());

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const sectorQuery = sectorFilter ? `?sectorType=${sectorFilter}` : "";
      const movParams = new URLSearchParams({ limit: "50" });
      if (sectorFilter) movParams.set("sectorType", sectorFilter);
      if (movWarehouseId && movWarehouseId !== "ALL" && movWarehouseId !== "OTHER") {
        movParams.set("warehouseId", movWarehouseId);
      }
      const movQuery = `/api/inventory/movements?${movParams.toString()}`;
      const [uRes, cRes, wRes, iRes, mRes] = await Promise.all([
        safeFetchJson<{ units?: UomRecord[] }>("/api/inventory/uom"),
        safeFetchJson<{ categories?: CategoryRecord[] }>("/api/inventory/categories"),
        safeFetchJson<{ warehouses?: WarehouseRecord[] }>("/api/inventory/warehouses"),
        safeFetchJson<{ items?: InventoryItemRecord[] }>(`/api/inventory/items${sectorQuery}`),
        safeFetchJson<{ movements?: StockMovementRecord[] }>(movQuery),
      ]);
      if (uRes.ok && uRes.data?.units) {
        setUnits(uRes.data.units);
        if (!baseUnitId && uRes.data.units.length > 0) {
          setBaseUnitId(uRes.data.units[0].id);
        }
      }
      if (cRes.ok && cRes.data?.categories) {
        setCategories(cRes.data.categories);
        if (!categoryId && cRes.data.categories.length > 0) {
          setCategoryId(cRes.data.categories[0].id);
        }
      }
      if (wRes.ok && wRes.data?.warehouses) {
        setWarehouses(wRes.data.warehouses);
        if (!defaultWarehouseId && wRes.data.warehouses.length > 0) {
          setDefaultWarehouseId(wRes.data.warehouses[0].id);
          setMovWarehouseId(wRes.data.warehouses[0].id);
        }
      }
      if (iRes.ok && iRes.data?.items) {
        setItems(iRes.data.items);
        if (!movItemId && iRes.data.items.length > 0) {
          setMovItemId(iRes.data.items[0].id);
          setMovUnitId(iRes.data.items[0].baseUnitId);
        }
      }
      if (mRes.ok && mRes.data?.movements) {
        setMovements(mRes.data.movements);
      }
    } finally {
      setLoading(false);
    }
  }, [sectorFilter, baseUnitId, categoryId, defaultWarehouseId, movItemId, movWarehouseId]);

  const [showArchivedItems, setShowArchivedItems] = useState(false);
  const [hideTestRecords, setHideTestRecords] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState("");
  const [bulkInvBusy, setBulkInvBusy] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);

  const filteredInventoryItems = useMemo(
    () =>
      filterOutSyntheticTestRecords(items, hideTestRecords).visible.filter(
        (i) =>
          (showArchivedItems ? true : i.isActive !== false) &&
          (zoneFilter === "ALL" || i.whZone === zoneFilter) &&
          (expiryFilter === "ALL" || i.expirySummary?.status === expiryFilter)
      ),
    [items, hideTestRecords, showArchivedItems, zoneFilter, expiryFilter]
  );

  const invBulk = useBulkSelection(
    useMemo(() => filteredInventoryItems.map((i) => i.id), [filteredInventoryItems])
  );

  const handleBulkInventoryAction = async (
    bulkOp: "PUBLISH_PORTAL" | "UNPUBLISH_PORTAL" | "SET_STATUS",
    status?: "ACTIVE" | "ARCHIVED"
  ) => {
    if (invBulk.selectedIds.length === 0) return;
    setBulkInvBusy(true);
    try {
      const res = await safeFetchJson<{ success?: boolean; message?: string; error?: string }>(
        "/api/ops/inventory/control",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "BULK_CONTROL_ACTION",
            bulkOp,
            status,
            itemIds: invBulk.selectedIds,
          }),
        }
      );
      notify(res.ok ? res.data?.message || "✅ تم التنفيذ الجماعي بنجاح" : res.data?.error || "تعذر التنفيذ");
      if (res.ok) {
        invBulk.clearSelection();
        await Promise.all([loadAll(), onRefreshState?.()]);
      }
    } finally {
      setBulkInvBusy(false);
    }
  };

  const handleConfirmBulkDeleteInventory = async (referencedPolicy: "ARCHIVE" | "SKIP") => {
    if (invBulk.selectedIds.length === 0) return;
    setBulkInvBusy(true);
    try {
      const res = await safeFetchJson<{ success?: boolean; message?: string; error?: string }>(
        "/api/ops/inventory/control",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "BULK_CONTROL_ACTION",
            bulkOp: "BULK_DELETE",
            itemIds: invBulk.selectedIds,
            referencedPolicy,
          }),
        }
      );
      notify(res.ok ? res.data?.message || "✅ تم حذف المحدد بنجاح" : res.data?.error || "تعذر الحذف");
      if (res.ok) {
        setBulkDeleteOpen(false);
        invBulk.clearSelection();
        await Promise.all([loadAll(), onRefreshState?.()]);
      }
    } finally {
      setBulkInvBusy(false);
    }
  };

  const handleBulkExportInventoryCsv = () => {
    const selectedRows = filteredInventoryItems.filter((i) => invBulk.selectedSet.has(i.id));
    if (selectedRows.length === 0) return;
    const headers = ["SKU", "اسم الصنف", "التصنيف", "الوحدة الأساسية", "سعر الشراء", "سعر الجملة", "سعر التجزئة", "الرصيد"];
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [
      headers.map(esc).join(","),
      ...selectedRows.map((i) =>
        [
          i.sku,
          i.nameAr,
          i.category?.nameAr || "",
          i.baseUnit?.nameAr || "",
          i.purchasePrice ?? 0,
          i.wholesalePrice ?? 0,
          i.retailPrice ?? 0,
          i.totalBaseQty ?? 0,
        ]
          .map(esc)
          .join(",")
      ),
    ];
    const blob = new Blob([`\uFEFF${lines.join("\n")}`], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `inventory-selected-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    notify(`✅ تم تصدير ${selectedRows.length} صنفاً إلى CSV`);
  };

  const handleRefresh = useCallback(async () => {
    try {
      await Promise.all([loadAll(), onRefreshState?.()]);
      setLastRefreshedAt(new Date().toISOString());
      onToast?.(isAr ? "✅ تم تحديث أصناف المخزون والأرصدة بنجاح" : "✅ Inventory items & stock refreshed");
    } catch {
      onToast?.(isAr ? "تعذر تحديث بيانات المخزون" : "Failed to refresh inventory");
    }
  }, [isAr, loadAll, onRefreshState, onToast]);

  const handleArchiveItem = useCallback(
    async (item: InventoryItemRecord) => {
      try {
        const res = await safeFetchJson<{ message?: string; error?: string }>("/api/system/lifecycle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entityType: "InventoryItem", id: item.id, action: "ARCHIVE" }),
        });
        if (!res.ok) throw new Error(res.data?.message || res.data?.error || res.error);
        notify(res.data?.message || "تمت أرشفة الصنف بنجاح");
        await loadAll();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "تعذر أرشفة الصنف";
        notify(msg);
      }
    },
    [loadAll, notify]
  );

  const handleRestoreItem = useCallback(
    async (item: InventoryItemRecord) => {
      try {
        const res = await safeFetchJson<{ message?: string; error?: string }>("/api/system/lifecycle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entityType: "InventoryItem", id: item.id, action: "RESTORE" }),
        });
        if (!res.ok) throw new Error(res.data?.message || res.data?.error || res.error);
        notify(res.data?.message || "تمت استعادة الصنف بنجاح");
        await loadAll();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "تعذر استعادة الصنف";
        notify(msg);
      }
    },
    [loadAll, notify]
  );

  const handleDeleteItem = useCallback(
    async (item: InventoryItemRecord, skipConfirm = false) => {
      if (
        !skipConfirm &&
        !(await confirmAction({
          title: "حذف أو أرشفة الصنف",
          description: `هل أنت متأكد من حذف الصنف (${item.nameAr})؟ في حال وجود حركات مخزنية أو فواتير مرتبطة سيتم أرشفته آلياً حفاظاً على التاريخ المالي.`,
          confirmLabel: "حذف / أرشفة",
          cancelLabel: "إلغاء",
          tone: "danger",
        }))
      )
        return;
      try {
        const res = await safeFetchJson<{ message?: string; error?: string }>("/api/system/lifecycle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entityType: "InventoryItem", id: item.id, action: "SAFE_DELETE" }),
        });
        if (!res.ok) throw new Error(res.data?.message || res.data?.error || res.error);
        notify(res.data?.message || "تمت العملية بنجاح");
        await loadAll();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "تعذر حذف الصنف";
        notify(msg);
      }
    },
    [confirmAction, loadAll, notify]
  );

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadAll();
    });
    return () => {
      active = false;
    };
  }, [loadAll]);

  function addConversionRow() {
    setConversions((prev) => [
      ...prev,
      {
        unitId: units[1]?.id || "OTHER",
        customUnitLabel: "",
        factorToBase: "10",
        barcode: "",
        sellPrice: "",
        isDefaultSalesUnit: false,
        isDefaultPurchaseUnit: false,
      },
    ]);
  }

  function openEditItemForm(item: InventoryItemRecord) {
    setEditingItemId(item.id);
    setSku(item.sku || "");
    setBarcode(item.barcode || "");
    setNameAr(item.nameAr || "");
    setNameEn(item.nameEn || "");
    setItemSectorType("COMMERCIAL");
    setCategoryId(item.category?.id || categories[0]?.id || "");
    setItemType(item.itemType || "STOCKABLE");
    setGrade(item.grade || "درجة أولى");
    setOrigin(item.origin || "محلي");
    setProducerCompany(item.producerCompany || "");
    setCountryOfOrigin(item.countryOfOrigin || "");
    setProductionDate(item.productionDate || "");
    setExpiryDate(item.expiryDate || "");
    setBaseUnitId(item.baseUnitId || units[0]?.id || "");
    setDefaultWarehouseId(item.defaultWarehouse?.id || warehouses[0]?.id || "");
    setWhZone(item.whZone || "");
    setZoneLocation(item.zoneLocation || "");
    setZoneBin(item.zoneBin || "");
    setItemImageUrl(item.imageUrl || "");
    setItemMediaGallery(item.mediaGallery || []);
    setItemShortVideoUrl(item.shortVideoUrl || null);
    setItemVideoPosterUrl(item.videoPosterUrl || null);
    setItemVideoDurationSec(item.videoDurationSec ?? null);
    setOpeningQty("");
    setPurchasePrice(item.purchasePrice ? String(item.purchasePrice) : "");
    setDispatchCost(item.dispatchCost ? String(item.dispatchCost) : "");
    setTaxRate(item.taxRate ? String(item.taxRate) : "");
    setWholesalePrice(item.wholesalePrice ? String(item.wholesalePrice) : "");
    setRetailPrice(item.retailPrice ? String(item.retailPrice) : "");
    setConversions(
      (item.conversions || []).map((c) => ({
        unitId: c.unitId,
        customUnitLabel: c.customUnitLabel || "",
        factorToBase: String(c.factorToBase || 1),
        barcode: "",
        sellPrice: c.sellPrice ? String(c.sellPrice) : "",
        isDefaultSalesUnit: false,
        isDefaultPurchaseUnit: false,
      }))
    );
    setShowItemForm(true);
  }

  async function handleSaveItem(e: React.FormEvent) {
    e.preventDefault();
    if (!nameAr.trim()) return;
    setSavingItem(true);
    try {
      const res = await safeFetchJson<{ success?: boolean; error?: string }>("/api/inventory/items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(editingItemId ? { id: editingItemId } : { duplicatePolicy: "REJECT" }),
          sku: sku.trim() || undefined,
          barcode: barcode.trim() || undefined,
          nameAr: nameAr.trim(),
          nameEn: nameEn.trim() || nameAr.trim(),
          sectorType: sectorFilter || itemSectorType,
          categoryId,
          customCategoryName: categoryId === "OTHER" ? customCategoryName.trim() : undefined,
          itemType,
          customItemType: itemType === "OTHER" ? customItemType.trim() : undefined,
          grade,
          customGrade: grade === "OTHER" ? customGrade.trim() : undefined,
          origin,
          customOrigin: origin === "OTHER" ? customOrigin.trim() : undefined,
          producerCompany: producerCompany.trim() || undefined,
          countryOfOrigin: countryOfOrigin.trim() || undefined,
          productionDate: productionDate.trim() || undefined,
          expiryDate: expiryDate.trim() || undefined,
          baseUnitId,
          customBaseUnitName: baseUnitId === "OTHER" ? customBaseUnitName.trim() : undefined,
          defaultWarehouseId,
          customWarehouseName: defaultWarehouseId === "OTHER" ? customWarehouseName.trim() : undefined,
          whZone: whZone.trim() || undefined,
          zoneLocation: zoneLocation.trim() || undefined,
          zoneBin: zoneBin.trim() || undefined,
          imageUrl: editingItemId ? (itemImageUrl.trim() || null) : (itemImageUrl.trim() || undefined),
          mediaGallery: itemMediaGallery,
          shortVideoUrl: itemShortVideoUrl,
          videoPosterUrl: itemVideoPosterUrl,
          videoDurationSec: itemVideoDurationSec,
          openingQty: Number(openingQty) || 0,
          purchasePrice: Number(purchasePrice) || 0,
          dispatchCost: Number(dispatchCost) || 0,
          taxRate: Number(taxRate) || 0,
          wholesalePrice: Number(wholesalePrice) || 0,
          retailPrice: Number(retailPrice) || 0,
          conversions: conversions.map((c) => ({
            unitId: c.unitId,
            customUnitLabel: c.unitId === "OTHER" ? c.customUnitLabel.trim() : undefined,
            factorToBase: Number(c.factorToBase) || 1,
            barcode: c.barcode.trim() || undefined,
            sellPrice: c.sellPrice ? Number(c.sellPrice) : undefined,
            isDefaultSalesUnit: c.isDefaultSalesUnit,
            isDefaultPurchaseUnit: c.isDefaultPurchaseUnit,
          })),
        }),
      });
      if (!res.ok || !res.data?.success) {
        notify(res.data?.error || (isAr ? "تعذر حفظ بطاقة الصنف" : "Failed to save item"));
        return;
      }
      notify(isAr ? "تم حفظ بطاقة الصنف والوحدات المتعددة بنجاح" : "Item & multi-unit conversions saved");
      setSku("");
      setBarcode("");
      setNameAr("");
      setNameEn("");
      setCustomCategoryName("");
      setCustomBaseUnitName("");
      setCustomWarehouseName("");
      setWhZone("");
      setZoneLocation("");
      setZoneBin("");
      setItemImageUrl("");
      setItemMediaGallery([]);
      setItemShortVideoUrl(null);
      setItemVideoPosterUrl(null);
      setItemVideoDurationSec(null);
      setCustomItemType("");
      setCustomGrade("");
      setCustomOrigin("");
      setProducerCompany("");
      setCountryOfOrigin("");
      setProductionDate("");
      setExpiryDate("");
      setOpeningQty("");
      setPurchasePrice("");
      setDispatchCost("");
      setTaxRate("");
      setWholesalePrice("");
      setRetailPrice("");
      setConversions([]);
      setEditingItemId(null);
      setShowItemForm(false);
      await loadAll();
    } finally {
      setSavingItem(false);
    }
  }

  async function handleBulkImportSubmit(e: React.FormEvent) {
    e.preventDefault();
    const rawLines = bulkImportText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (rawLines.length === 0) return;

    const rows = rawLines
      .map((line) => {
        const parts = line.split(/[,;\t|]+/).map((p) => p.trim());
        const name = parts[0] || "";
        if (!name || name === "الاسم" || name.toLowerCase() === "name") return null;
        return {
          nameAr: name,
          sku: parts[1] || undefined,
          producerCompany: parts[2] || undefined,
          countryOfOrigin: parts[3] || undefined,
          productionDate: parts[4] || undefined,
          expiryDate: parts[5] || undefined,
          unitLabel: parts[6] || "كرتون",
          categoryLabel: parts[7] || undefined,
          openingQty: Number(parts[8] || 0),
          purchasePrice: Number(parts[9] || 0),
          dispatchCost: Number(parts[10] || 0),
          taxRate: Number(parts[11] || 0),
          wholesalePrice: Number(parts[12] || 0),
          retailPrice: Number(parts[13] || parts[12] || 0),
          gallery_urls: parts[14] || undefined,
          short_video_url: parts[15] || undefined,
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);

    if (rows.length === 0) {
      notify(isAr ? "لم يتم العثور على صفوف صالحة للاستيراد" : "No valid rows found");
      return;
    }

    setImportingBulk(true);
    try {
      const res = await safeFetchJson<{ success?: boolean; importedCount?: number; message?: string; error?: string }>(
        "/api/inventory/items",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "BULK_IMPORT_ITEMS",
            sectorType: sectorFilter || itemSectorType,
            rows,
          }),
        }
      );
      if (!res.ok || !res.data?.success) {
        notify(res.data?.error || (isAr ? "تعذر الاستيراد الجماعي" : "Bulk import failed"));
        return;
      }
      notify(res.data.message || `✅ تم استيراد ${res.data.importedCount ?? rows.length} صنفاً`);
      setBulkImportText("");
      setShowBulkImport(false);
      await loadAll();
    } finally {
      setImportingBulk(false);
    }
  }

  const activeMovItem = items.find((i) => i.id === movItemId);
  const resolvedFactor = (() => {
    if (!activeMovItem) return 1;
    if (movUnitId === "OTHER") return Math.max(0.0001, Number(movCustomFactor) || 1);
    if (!movUnitId || movUnitId === activeMovItem.baseUnitId) return 1;
    const conv = activeMovItem.conversions?.find((c) => c.unitId === movUnitId);
    return conv?.factorToBase || 1;
  })();
  const previewBaseQty = Math.round(((Number(movQty) || 0) * resolvedFactor + Number.EPSILON) * 10000) / 10000;

  async function handleUploadImageAsset(file: File, target: "item" | "movement") {
    if (target === "item") setUploadingItemImage(true);
    else setUploadingMovImage(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      if (target === "item" && editingItemId) fd.append("itemId", editingItemId);
      if (target === "movement" && movItemId) fd.append("itemId", movItemId);
      const uploadHeaders: Record<string, string> = {};
      const token = getStoredSessionToken();
      if (token) {
        uploadHeaders["Authorization"] = `Bearer ${token}`;
        uploadHeaders["x-uas-session-token"] = token;
      }
      const hostSub =
        !isNativeAndroid() && typeof window !== "undefined"
          ? extractSubdomainSlugFromHost(window.location.host)
          : null;
      const tid = hostSub || getStoredTenantSlug() || getStoredTenantId();
      if (tid && tid !== "default") {
        uploadHeaders["x-uas-tenant-id"] = tid;
      }
      const res = await fetch("/api/inventory/item-image", {
        method: "POST",
        headers: uploadHeaders,
        credentials: "include",
        body: fd,
      });
      const data = (await res.json()) as { success?: boolean; imageUrl?: string; error?: string };
      if (!res.ok || !data.success || !data.imageUrl) {
        notify(data.error || (isAr ? "تعذر رفع الصورة (PNG/JPG/WEBP <= 2MB)" : "Image upload failed"));
        return;
      }
      if (target === "item") setItemImageUrl(data.imageUrl);
      else setMovImageUrl(data.imageUrl);
      notify(isAr ? "تم رفع صورة الصنف بنجاح" : "Item image uploaded");
    } catch {
      notify(isAr ? "خطأ أثناء رفع الصورة" : "Error uploading image");
    } finally {
      if (target === "item") setUploadingItemImage(false);
      else setUploadingMovImage(false);
    }
  }

  async function handleRecordMovement(e: React.FormEvent) {
    e.preventDefault();
    if (!movItemId || savingMov) return;
    const movFp = JSON.stringify({
      i: movItemId,
      w: movWarehouseId,
      t: movType,
      u: movUnitId || activeMovItem?.baseUnitId,
      q: Number(movQty) || 0,
      c: Number(movUnitCost) || 0,
      r: movReference.trim(),
    });
    setSavingMov(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        compoundBreakdown?: string;
        warning?: string;
        error?: string;
      }>("/api/inventory/movements", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": getIntentIdempotencyKey(movIntentKeysRef.current, movFp, "mov"),
        },
        body: JSON.stringify({
          itemId: movItemId,
          warehouseId: movWarehouseId,
          customWarehouseName: movWarehouseId === "OTHER" ? movCustomWarehouse.trim() : undefined,
          movementType: movType,
          enteredUnitId: movUnitId || activeMovItem?.baseUnitId,
          customUnitLabel: movUnitId === "OTHER" ? movCustomUnitLabel.trim() : undefined,
          factorToBase: resolvedFactor,
          enteredQty: Number(movQty) || 0,
          unitCost: Number(movUnitCost) || 0,
          referenceType: "MANUAL",
          referenceId: movReference.trim() || undefined,
          notes: movNotes.trim() || undefined,
          costCenterId: movCostCenterId || undefined,
          batchCode: movBatchCode.trim() || undefined,
          expiresAt: movExpiresAt.trim() || undefined,
          whZone: movWhZone.trim() || undefined,
          zoneLocation: movZoneLocation.trim() || undefined,
          zoneBin: movZoneBin.trim() || undefined,
          shipmentRef: movShipmentRef.trim() || undefined,
          deliveryNoteRef: movDeliveryNoteRef.trim() || undefined,
          orderedQty: movOrderedQty.trim() ? Number(movOrderedQty) : undefined,
          imageUrl: movImageUrl.trim() || undefined,
        }),
      });
      if (!res.ok || !res.data?.success) {
        notify(res.data?.error || (isAr ? "تعذر تسجيل الحركة المخزنية" : "Failed to record movement"));
        return;
      }
      clearIntentIdempotencyKey(movIntentKeysRef.current, movFp);
      notify(
        res.data.warning ||
        (isAr
          ? `تم تسجيل الحركة المخزنية • الرصيد المركب: ${res.data.compoundBreakdown || ""}`
          : `Movement recorded • Stock: ${res.data.compoundBreakdown || ""}`)
      );
      setMovQty("1");
      setMovReference("");
      setMovNotes("");
      setMovBatchCode("");
      setMovExpiresAt("");
      setMovShipmentRef("");
      setMovDeliveryNoteRef("");
      setMovOrderedQty("");
      setMovImageUrl("");
      await loadAll();
    } catch {
      notify(isAr ? "⚠️ خطأ في الاتصال أثناء تسجيل الحركة المخزنية" : "Network error recording movement");
    } finally {
      setSavingMov(false);
    }
  }

  return (
    <div className="space-y-4 text-xs">
      {/* Header */}
      <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <Boxes className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-black">
                {isAr ? "بطاقات الأصناف والمخزون متعدد الوحدات" : "Item Master Data & Multi-Unit Inventory"}
              </h3>
              <p className="text-[11px] text-slate-500">
                {isAr
                  ? "إدارة الأصناف ومعاملات التحويل (كرتون / ربطة / حبة / أخرى مخصصة) مع الرصيد المركب"
                  : "Manage items, multi-unit conversion factors (with universal Other/Custom option), & compound stock"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {lastRefreshedAt && (
              <span className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold">
                {formatRefreshTimestamp(lastRefreshedAt, isAr ? "ar" : "en")}
              </span>
            )}
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={loading}
              className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>{isAr ? "تحديث" : "Refresh"}</span>
            </button>
            {!readOnly && (
              <button
                type="button"
                onClick={() => {
                  setEditingItemId(null);
                  setShowItemForm((v) => !v);
                }}
                className="px-3.5 py-1.5 rounded-xl accent-bg font-black inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{isAr ? "+ إضافة بطاقة صنف" : "+ Add Item Master"}</span>
              </button>
            )}
            <ActionOverflowMenu
              testId="inventory-items-overflow"
              label={isAr ? "خيارات الأصناف" : "Inventory Options"}
              size="sm"
              items={[
                {
                  id: "toggle-archived",
                  label: showArchivedItems
                    ? isAr
                      ? "إخفاء الأصناف المؤرشفة"
                      : "Hide Archived Items"
                    : isAr
                      ? "إظهار الأصناف المؤرشفة"
                      : "Show Archived Items",
                  icon: <Archive className="w-3.5 h-3.5" />,
                  onClick: () => setShowArchivedItems((p) => !p),
                },
                {
                  id: "toggle-test",
                  label: hideTestRecords
                    ? isAr
                      ? "إظهار الأصناف التجريبية"
                      : "Show Test Items"
                    : isAr
                      ? "إخفاء الأصناف التجريبية"
                      : "Hide Test Items",
                  onClick: () => setHideTestRecords((p) => !p),
                },
                {
                  id: "refresh",
                  label: isAr ? "إعادة تحميل المخزون" : "Reload Stock",
                  icon: <RefreshCw className="w-3.5 h-3.5" />,
                  onClick: () => void handleRefresh(),
                },
              ]}
            />
            {!readOnly && (
              <button
                type="button"
                data-testid="inventory-bulk-import-toggle"
                onClick={() => setShowBulkImport((p) => !p)}
                className="px-2.5 py-1.5 rounded-lg border border-indigo-400 text-indigo-700 dark:text-indigo-300 font-bold text-xs inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{isAr ? "استيراد جماعي للأصناف" : "Bulk Import Items"}</span>
              </button>
            )}
          </div>
        </div>

        {/* Bulk Items Import Drawer (CSV / Tab / Pipe Paste) */}
        {showBulkImport && !readOnly && (
          <form
            onSubmit={handleBulkImportSubmit}
            className="p-4 rounded-xl bg-indigo-50/40 dark:bg-indigo-950/20 border border-indigo-200 dark:border-indigo-800 space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-extrabold text-indigo-800 dark:text-indigo-200">
                {isAr
                  ? "استيراد جماعي للأصناف والكميات والأسعار (سطر لكل صنف)"
                  : "Bulk Item Import (One row per line)"}
              </div>
              <span className="text-[11px] text-slate-500">
                {isAr
                  ? "الصيغة: الاسم، SKU، الشركة المنتجة، بلد المنشأ، تاريخ الإنتاج، تاريخ الانتهاء، الوحدة، التصنيف، الكمية، سعر الشراء، تكلفة التوصيل، الضريبة %، سعر الجملة، سعر التجزئة • اختياري: gallery_urls، short_video_url"
                  : "Format: Name, SKU, Producer, Country, ProdDate, ExpDate, Unit, Category, Qty, PurchasePrice, DispatchCost, Tax%, Wholesale, Retail • Optional: gallery_urls, short_video_url"}
              </span>
            </div>
            <textarea id={`${formUid}-f18`} name="textarea_field_18" aria-label="إدخال نص"
              rows={4}
              value={bulkImportText}
              onChange={(e) => setBulkImportText(e.target.value)}
              placeholder={
                isAr
                  ? "أرز بسمتي 10 كجم, RICE-10, شركة الأرز, الهند, 2026-01-10, 2027-01-10, كيس 10 كجم, مواد غذائية, 50, 7500, 300, 5, 8800, 9200"
                  : "Basmati Rice 10kg, RICE-10, Rice Co, India, 2026-01-10, 2027-01-10, Bag 10kg, Food, 50, 7500, 300, 5, 8800, 9200"
              }
              className="w-full rounded-xl border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 p-2.5 font-mono text-[11px]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowBulkImport(false)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold"
              >
                {isAr ? "إلغاء" : "Cancel"}
              </button>
              <button
                type="submit"
                disabled={importingBulk}
                data-testid="inventory-bulk-import-submit"
                className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-black disabled:opacity-50"
              >
                {importingBulk
                  ? isAr
                    ? "جاري الاستيراد..."
                    : "Importing..."
                  : isAr
                    ? "اعتماد الاستيراد الجماعي"
                    : "Run Bulk Import"}
              </button>
            </div>
            <SkuMediaBatchMatcher
              items={items.map((it) => ({ id: it.id, sku: it.sku, nameAr: it.nameAr }))}
              lang={lang}
              onUploadedAction={() => void loadAll()}
            />
          </form>
        )}

        {/* Item Master Creation Form */}
        {showItemForm && !readOnly && (
          <form
            onSubmit={handleSaveItem}
            className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-3"
          >
            <div className="font-extrabold text-slate-700 dark:text-slate-200">
              {editingItemId
                ? isAr
                  ? "تعديل بطاقة الصنف والبيانات التجارية"
                  : "Edit Item Master Card"
                : isAr
                  ? "بطاقة صنف جديدة (تدعم خيار أخرى / مخصص في كل الحقول)"
                  : "New Item Master (Universal Other / Custom Support)"}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <input id={`${formUid}-f19`} name="text_field_19" aria-label={isAr ? "اسم الصنف بالعربية *" : "Item Name (AR) *"}
                type="text"
                required
                value={nameAr}
                onChange={(e) => setNameAr(e.target.value)}
                placeholder={isAr ? "اسم الصنف بالعربية *" : "Item Name (AR) *"}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
              />
              <input id={`${formUid}-f20`} name="text_field_20" aria-label={isAr ? "الاسم بالإنجليزية" : "Item Name (EN)"}
                type="text"
                value={nameEn}
                onChange={(e) => setNameEn(e.target.value)}
                placeholder={isAr ? "الاسم بالإنجليزية" : "Item Name (EN)"}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2"
              />
              <input id={`${formUid}-f21`} name="text_field_21" aria-label={isAr ? "رمز الصنف SKU (تلقائي إذا فارغ)" : "SKU (Auto if empty)"}
                type="text"
                value={sku}
                onChange={(e) => setSku(e.target.value)}
                placeholder={isAr ? "رمز الصنف SKU (تلقائي إذا فارغ)" : "SKU (Auto if empty)"}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono"
              />
              <input id={`${formUid}-f22`} name="text_field_22" aria-label={isAr ? "الباركود" : "Barcode"}
                type="text"
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                placeholder={isAr ? "الباركود" : "Barcode"}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono"
              />
            </div>

            {/* Commercial & Expiry Metadata + Cost/Tax/Opening Inputs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              <div>
                <label htmlFor={`${formUid}-f2`} className="block text-[11px] font-bold text-slate-500 mb-0.5">
                  {isAr ? "الشركة المنتجة" : "Producer Company"}
                </label>
                <input id={`${formUid}-f2`} name="text_field_2"
                  type="text"
                  value={producerCompany}
                  onChange={(e) => setProducerCompany(e.target.value)}
                  placeholder={isAr ? "اسم الشركة المصنعة / المنتجة" : "Producer / Brand"}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f3`} className="block text-[11px] font-bold text-slate-500 mb-0.5">
                  {isAr ? "بلد المنشأ" : "Country of Origin"}
                </label>
                <input id={`${formUid}-f3`} name="text_field_3"
                  type="text"
                  value={countryOfOrigin}
                  onChange={(e) => setCountryOfOrigin(e.target.value)}
                  placeholder={isAr ? "اليمن / السعودية / الهند..." : "Country"}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f4`} className="block text-[11px] font-bold text-slate-500 mb-0.5">
                  {isAr ? "تاريخ الإنتاج" : "Production Date"}
                </label>
                <input id={`${formUid}-f4`} name="date_field_4"
                  type="date"
                  value={productionDate}
                  onChange={(e) => setProductionDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f5`} className="block text-[11px] font-bold text-slate-500 mb-0.5">
                  {isAr ? "تاريخ الانتهاء" : "Expiry Date"}
                </label>
                <input id={`${formUid}-f5`} name="date_field_5"
                  type="date"
                  value={expiryDate}
                  onChange={(e) => setExpiryDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f6`} className="block text-[11px] font-bold text-slate-500 mb-0.5">
                  {isAr ? "الكمية الافتتاحية" : "Opening Qty"}
                </label>
                <input id={`${formUid}-f6`} name="number_field_6"
                  type="number"
                  step="any"
                  min="0"
                  value={openingQty}
                  onChange={(e) => setOpeningQty(e.target.value)}
                  placeholder="0"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f7`} className="block text-[11px] font-bold text-slate-500 mb-0.5">
                  {isAr ? "تكلفة الشحن / الترحيل" : "Dispatch Cost"}
                </label>
                <input id={`${formUid}-f7`} name="number_field_7"
                  type="number"
                  step="any"
                  min="0"
                  value={dispatchCost}
                  onChange={(e) => setDispatchCost(e.target.value)}
                  placeholder="0"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f8`} className="block text-[11px] font-bold text-slate-500 mb-0.5">
                  {isAr ? "نسبة الضريبة %" : "Tax Rate %"}
                </label>
                <input id={`${formUid}-f8`} name="number_field_8"
                  type="number"
                  step="any"
                  min="0"
                  max="100"
                  value={taxRate}
                  onChange={(e) => setTaxRate(e.target.value)}
                  placeholder="0"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono"
                />
              </div>
            </div>

            {/* Universal "Other / Custom" Lookup Selectors */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {/* Category */}
              <div className="space-y-1">
                <label htmlFor={`${formUid}-f9`} className="text-[11px] font-bold text-slate-500">{isAr ? "التصنيف (Category)" : "Category"}</label>
                <select id={`${formUid}-f9`} name="select_field_9"
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.nameAr}</option>
                  ))}
                  <option value="OTHER">{isAr ? "➕ أخرى / مخصص (Other)" : "➕ Other / Custom"}</option>
                </select>
                {categoryId === "OTHER" && (
                  <input id={`${formUid}-f23`} name="text_field_23" aria-label={isAr ? "اكتب اسم التصنيف المخصص..." : "Custom category name..."}
                    type="text"
                    required
                    value={customCategoryName}
                    onChange={(e) => setCustomCategoryName(e.target.value)}
                    placeholder={isAr ? "اكتب اسم التصنيف المخصص..." : "Custom category name..."}
                    className="w-full rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                )}
              </div>

              {/* Item Type */}
              <div className="space-y-1">
                <label htmlFor={`${formUid}-f10`} className="text-[11px] font-bold text-slate-500">{isAr ? "نوع الصنف (Item Type)" : "Item Type"}</label>
                <select id={`${formUid}-f10`} name="select_field_10"
                  value={itemType}
                  onChange={(e) => setItemType(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  <option value="STOCKABLE">{isAr ? "مخزني (Stockable)" : "Stockable"}</option>
                  <option value="CONSUMABLE">{isAr ? "استهلاكي (Consumable)" : "Consumable"}</option>
                  <option value="SERVICE">{isAr ? "خدمي (Service)" : "Service"}</option>
                  <option value="OTHER">{isAr ? "➕ أخرى / مخصص (Other)" : "➕ Other / Custom"}</option>
                </select>
                {itemType === "OTHER" && (
                  <input id={`${formUid}-f24`} name="text_field_24" aria-label={isAr ? "اكتب نوع الصنف المخصص..." : "Custom item type..."}
                    type="text"
                    required
                    value={customItemType}
                    onChange={(e) => setCustomItemType(e.target.value)}
                    placeholder={isAr ? "اكتب نوع الصنف المخصص..." : "Custom item type..."}
                    className="w-full rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                )}
              </div>

              {/* Base Unit */}
              <div className="space-y-1">
                <label htmlFor={`${formUid}-f11`} className="text-[11px] font-bold text-slate-500">{isAr ? "الوحدة الأساسية (Base UOM)" : "Base Unit"}</label>
                <select id={`${formUid}-f11`} name="select_field_11"
                  value={baseUnitId}
                  onChange={(e) => setBaseUnitId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  {units.map((u) => (
                    <option key={u.id} value={u.id}>{u.nameAr} ({u.code})</option>
                  ))}
                  <option value="OTHER">{isAr ? "➕ وحدة أخرى مخصصة (Other)" : "➕ Other / Custom Unit"}</option>
                </select>
                {baseUnitId === "OTHER" && (
                  <input id={`${formUid}-f25`} name="text_field_25" aria-label={isAr ? "اكتب اسم الوحدة الأساسية (مثلاً: قدح، جالون)..." : "Custom base unit..."}
                    type="text"
                    required
                    value={customBaseUnitName}
                    onChange={(e) => setCustomBaseUnitName(e.target.value)}
                    placeholder={isAr ? "اكتب اسم الوحدة الأساسية (مثلاً: قدح، جالون)..." : "Custom base unit..."}
                    className="w-full rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                )}
              </div>

              {/* Grade */}
              <div className="space-y-1">
                <label htmlFor={`${formUid}-f12`} className="text-[11px] font-bold text-slate-500">{isAr ? "الدرجة / الجودة (Grade)" : "Grade"}</label>
                <select id={`${formUid}-f12`} name="select_field_12"
                  value={grade}
                  onChange={(e) => setGrade(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  <option value="درجة أولى">درجة أولى (Grade 1)</option>
                  <option value="درجة ثانية">درجة ثانية (Grade 2)</option>
                  <option value="ممتاز">ممتاز (Premium)</option>
                  <option value="OTHER">{isAr ? "➕ أخرى / مخصص (Other)" : "➕ Other / Custom"}</option>
                </select>
                {grade === "OTHER" && (
                  <input id={`${formUid}-f26`} name="text_field_26" aria-label={isAr ? "اكتب الدرجة المخصصة..." : "Custom grade..."}
                    type="text"
                    required
                    value={customGrade}
                    onChange={(e) => setCustomGrade(e.target.value)}
                    placeholder={isAr ? "اكتب الدرجة المخصصة..." : "Custom grade..."}
                    className="w-full rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                )}
              </div>

              {/* Origin */}
              <div className="space-y-1">
                <label htmlFor={`${formUid}-f13`} className="text-[11px] font-bold text-slate-500">{isAr ? "المصدر / المنشأ (Origin)" : "Origin"}</label>
                <select id={`${formUid}-f13`} name="select_field_13"
                  value={origin}
                  onChange={(e) => setOrigin(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  <option value="محلي">محلي (Local)</option>
                  <option value="مستورد">مستورد (Imported)</option>
                  <option value="OTHER">{isAr ? "➕ أخرى / مخصص (Other)" : "➕ Other / Custom"}</option>
                </select>
                {origin === "OTHER" && (
                  <input id={`${formUid}-f27`} name="text_field_27" aria-label={isAr ? "اكتب المصدر المخصص..." : "Custom origin..."}
                    type="text"
                    required
                    value={customOrigin}
                    onChange={(e) => setCustomOrigin(e.target.value)}
                    placeholder={isAr ? "اكتب المصدر المخصص..." : "Custom origin..."}
                    className="w-full rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                )}
              </div>

              {/* Default Warehouse */}
              <div className="space-y-1">
                <label htmlFor={`${formUid}-f14`} className="text-[11px] font-bold text-slate-500">{isAr ? "المستودع الافتراضي" : "Default Warehouse"}</label>
                <select id={`${formUid}-f14`} name="select_field_14"
                  value={defaultWarehouseId}
                  onChange={(e) => setDefaultWarehouseId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>{w.nameAr}</option>
                  ))}
                  <option value="OTHER">{isAr ? "➕ مستودع آخر مخصص (Other)" : "➕ Other / Custom Warehouse"}</option>
                </select>
                {defaultWarehouseId === "OTHER" && (
                  <input id={`${formUid}-f28`} name="text_field_28" aria-label={isAr ? "اكتب اسم المستودع الجديد..." : "New warehouse name..."}
                    type="text"
                    required
                    value={customWarehouseName}
                    onChange={(e) => setCustomWarehouseName(e.target.value)}
                    placeholder={isAr ? "اكتب اسم المستودع الجديد..." : "New warehouse name..."}
                    className="w-full rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                )}
              </div>
            </div>

            {/* Multi-Level Warehouse Location & Item Picture */}
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
              <div className="space-y-1">
                <label htmlFor={`${formUid}-wh-zone`} className="text-[11px] font-bold text-slate-500">
                  {isAr ? "المنطقة المخزنية (Zone)" : "Zone"}
                </label>
                <input
                  id={`${formUid}-wh-zone`}
                  name="whZone"
                  type="text"
                  value={whZone}
                  onChange={(e) => setWhZone(e.target.value)}
                  placeholder={isAr ? "مثال: قسم A / مبرد" : "e.g. Zone A / Cold"}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${formUid}-zone-loc`} className="text-[11px] font-bold text-slate-500">
                  {isAr ? "الموقع / الممر (Location)" : "Location / Aisle"}
                </label>
                <input
                  id={`${formUid}-zone-loc`}
                  name="zoneLocation"
                  type="text"
                  value={zoneLocation}
                  onChange={(e) => setZoneLocation(e.target.value)}
                  placeholder={isAr ? "مثال: رف R3" : "e.g. Rack R3"}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${formUid}-zone-bin`} className="text-[11px] font-bold text-slate-500">
                  {isAr ? "الخانة (Bin)" : "Bin"}
                </label>
                <input
                  id={`${formUid}-zone-bin`}
                  name="zoneBin"
                  type="text"
                  value={zoneBin}
                  onChange={(e) => setZoneBin(e.target.value)}
                  placeholder={isAr ? "مثال: B-04" : "e.g. B-04"}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${formUid}-item-image-file`} className="text-[11px] font-bold text-slate-500">
                  {isAr ? "صورة الصنف (معاينة / رفع / سحب وإفلات)" : "Item Picture (Preview / Drag & Drop)"}
                </label>
                <div className="flex items-center gap-2">
                  <ItemMediaControl
                    size="sm"
                    itemId={editingItemId}
                    scopeKey={sku || "item"}
                    imageUrl={itemImageUrl || null}
                    itemName={nameAr || (isAr ? "صنف مخزني" : "Inventory Item")}
                    sku={sku || undefined}
                    canUpload={!readOnly}
                    lang={lang}
                    onImageUpdated={(url) => {
                      setItemImageUrl(url);
                      if (editingItemId) {
                        setItems((prev) =>
                          prev.map((x) => (x.id === editingItemId ? { ...x, imageUrl: url } : x))
                        );
                      }
                    }}
                    onToast={notify}
                  />
                  <input
                    id={`${formUid}-item-image-file`}
                    name="itemImageFile"
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    disabled={uploadingItemImage}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUploadImageAsset(f, "item");
                    }}
                    className="w-full text-[10px] file:mr-2 file:py-1 file:px-2 file:rounded-lg file:border-0 file:bg-indigo-100 file:text-indigo-700 dark:file:bg-indigo-950 dark:file:text-indigo-200 file:font-bold"
                  />
                </div>
              </div>
              {!readOnly && (
                <div className="sm:col-span-2 lg:col-span-4">
                  <ItemMediaManager
                    itemId={editingItemId}
                    scopeKey={sku || "item"}
                    imageUrl={itemImageUrl || null}
                    mediaGallery={itemMediaGallery}
                    shortVideoUrl={itemShortVideoUrl}
                    videoPosterUrl={itemVideoPosterUrl}
                    videoDurationSec={itemVideoDurationSec}
                    lang={lang}
                    onChange={(next) => {
                      setItemImageUrl(next.imageUrl || "");
                      setItemMediaGallery(next.mediaGallery);
                      setItemShortVideoUrl(next.shortVideoUrl);
                      setItemVideoPosterUrl(next.videoPosterUrl);
                      setItemVideoDurationSec(next.videoDurationSec);
                      if (editingItemId) {
                        setItems((prev) =>
                          prev.map((x) =>
                            x.id === editingItemId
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
                      }
                    }}
                    onToast={notify}
                  />
                </div>
              )}
            </div>

            {/* Pricing Tiers */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-500">{isAr ? "سعر الشراء (للوحدة الأساسية)" : "Purchase Price"}</span>
                <input id={`${formUid}-f29`} name="number_field_29"
                  type="number"
                  step="any"
                  value={purchasePrice}
                  onChange={(e) => setPurchasePrice(e.target.value)}
                  placeholder="0.00"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-500">{isAr ? "سعر الجملة" : "Wholesale Price"}</span>
                <input id={`${formUid}-f30`} name="number_field_30"
                  type="number"
                  step="any"
                  value={wholesalePrice}
                  onChange={(e) => setWholesalePrice(e.target.value)}
                  placeholder="0.00"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-500">{isAr ? "سعر التجزئة" : "Retail Price"}</span>
                <input id={`${formUid}-f31`} name="number_field_31"
                  type="number"
                  step="any"
                  value={retailPrice}
                  onChange={(e) => setRetailPrice(e.target.value)}
                  placeholder="0.00"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono"
                />
              </label>
            </div>

            {/* Interactive Multi-Unit Conversion Table */}
            <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-extrabold inline-flex items-center gap-1.5">
                  <Layers className="w-4 h-4 text-emerald-600" />
                  <span>{isAr ? "الوحدات المتعددة ومعاملات التحويل (مثال: 1 كرتون = 240 حبة)" : "Multi-Unit Conversions (e.g. 1 Carton = 240 Pieces)"}</span>
                </span>
                <button
                  type="button"
                  onClick={addConversionRow}
                  className="px-2.5 py-1 rounded-lg border border-emerald-400 text-emerald-700 dark:text-emerald-300 font-bold inline-flex items-center gap-1"
                >
                  <Plus className="w-3 h-3" />
                  <span>{isAr ? "إضافة وحدة تحويل" : "Add Unit Tier"}</span>
                </button>
              </div>

              {conversions.map((row, idx) => (
                <div key={idx} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 items-center pt-1">
                  <select id={`${formUid}-f32-${idx}`} name={`select_field_32_${idx}`} aria-label="اختيار قيمة"
                    value={row.unitId}
                    onChange={(e) => {
                      const next = [...conversions];
                      next[idx].unitId = e.target.value;
                      setConversions(next);
                    }}
                    className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                  >
                    {units.map((u) => (
                      <option key={u.id} value={u.id}>{u.nameAr}</option>
                    ))}
                    <option value="OTHER">{isAr ? "➕ وحدة أخرى مخصصة" : "➕ Other / Custom Unit"}</option>
                  </select>

                  {row.unitId === "OTHER" ? (
                    <input id={`${formUid}-f33-${idx}`} name={`text_field_33_${idx}`} aria-label={isAr ? "اسم الوحدة المخصصة..." : "Custom unit label..."}
                      type="text"
                      required
                      value={row.customUnitLabel}
                      onChange={(e) => {
                        const next = [...conversions];
                        next[idx].customUnitLabel = e.target.value;
                        setConversions(next);
                      }}
                      placeholder={isAr ? "اسم الوحدة المخصصة..." : "Custom unit label..."}
                      className="rounded-lg border border-indigo-400 bg-transparent px-2 py-1.5"
                    />
                  ) : (
                    <input id={`${formUid}-f34-${idx}`} name={`text_field_34_${idx}`} aria-label={isAr ? "باركود الوحدة" : "Unit Barcode"}
                      type="text"
                      value={row.barcode}
                      onChange={(e) => {
                        const next = [...conversions];
                        next[idx].barcode = e.target.value;
                        setConversions(next);
                      }}
                      placeholder={isAr ? "باركود الوحدة" : "Unit Barcode"}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5 font-mono"
                    />
                  )}

                  <input id={`${formUid}-f35-${idx}`} name={`number_field_35_${idx}`} aria-label={isAr ? "المعامل للوحدة الأساسية *" : "Factor to Base *"}
                    type="number"
                    step="any"
                    min="0.0001"
                    required
                    value={row.factorToBase}
                    onChange={(e) => {
                      const next = [...conversions];
                      next[idx].factorToBase = e.target.value;
                      setConversions(next);
                    }}
                    placeholder={isAr ? "المعامل للوحدة الأساسية *" : "Factor to Base *"}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5 font-mono font-bold"
                  />

                  <input id={`${formUid}-f36-${idx}`} name={`number_field_36_${idx}`} aria-label={isAr ? "سعر بيع الوحدة" : "Unit Sell Price"}
                    type="number"
                    step="any"
                    value={row.sellPrice}
                    onChange={(e) => {
                      const next = [...conversions];
                      next[idx].sellPrice = e.target.value;
                      setConversions(next);
                    }}
                    placeholder={isAr ? "سعر بيع الوحدة" : "Unit Sell Price"}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1.5 font-mono"
                  />

                  <button
                    type="button"
                    onClick={() => setConversions((prev) => prev.filter((_, i) => i !== idx))}
                    className="px-2 py-1.5 rounded-lg border border-rose-300 text-rose-600 font-bold inline-flex items-center justify-center gap-1"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{isAr ? "حذف" : "Remove"}</span>
                  </button>
                </div>
              ))}
            </div>

            {/* Live Landed Cost & Totals Summary (P × Q) */}
            {(Number(purchasePrice) > 0 || Number(dispatchCost) > 0 || Number(taxRate) > 0) && (() => {
              const p = Number(purchasePrice) || 0;
              const d = Number(dispatchCost) || 0;
              const t = Number(taxRate) || 0;
              const landedUnit = Math.round((p + d + (p * t) / 100) * 100) / 100;
              const qty = Number(openingQty) || 0;
              const lineTotal = Math.round(landedUnit * qty * 100) / 100;
              return (
                <div className="p-2.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold">
                  <span>
                    {isAr ? "التكلفة الإجمالية للوحدة (شراء + شحن + ضريبة):" : "Landed Unit Cost:"}{" "}
                    <strong className="font-mono text-emerald-700 dark:text-emerald-300">{fmtNum(landedUnit)}</strong>
                  </span>
                  {qty > 0 && (
                    <span>
                      {isAr ? "إجمالي قيمة الكمية (P × Q):" : "Total Value (P × Q):"}{" "}
                      <strong className="font-mono text-emerald-700 dark:text-emerald-300">{fmtNum(lineTotal)}</strong>
                    </span>
                  )}
                </div>
              );
            })()}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditingItemId(null);
                  setShowItemForm(false);
                }}
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold"
              >
                {isAr ? "إلغاء" : "Cancel"}
              </button>
              <button
                type="submit"
                disabled={savingItem}
                className="px-4 py-1.5 rounded-lg accent-bg font-black disabled:opacity-50"
              >
                {savingItem ? (isAr ? "جاري الحفظ..." : "Saving...") : isAr ? "حفظ بطاقة الصنف" : "Save Item"}
              </button>
            </div>
          </form>
        )}

        {/* Inbound & Outbound Stock Movements Ledger (الوارد والصادر) */}
        <div
          data-testid="inventory-movements-ledger"
          className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3.5 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-extrabold inline-flex items-center gap-1.5 text-slate-800 dark:text-slate-100">
              <ArrowDownUp className="w-4 h-4 text-emerald-600" />
              <span>{isAr ? `سجل حركات الوارد والصادر (${movements.length})` : `Inbound & Outbound Movements (${movements.length})`}</span>
            </span>
            <span className="text-[11px] text-slate-500">
              {isAr ? "التاريخ والوقت بنمط يوم / شهر / سنة — س:د" : "Timestamps in dd / mm / yyyy — HH:mm"}
            </span>
          </div>
          {movements.length === 0 ? (
            <div className="text-center py-4 text-slate-500 text-[11px]">
              {isAr ? "لا توجد حركات وارد أو صادر مسجلة في هذا القطاع بعد." : "No inbound/outbound movements yet."}
            </div>
          ) : (
            <div className="overflow-x-auto max-h-64">
              <table className="w-full text-[11px] border-collapse">
                <thead>
                  <tr className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                    <th className="p-2 text-right font-bold">{isAr ? "التاريخ والوقت" : "Date & Time"}</th>
                    <th className="p-2 text-right font-bold">{isAr ? "الحركة" : "Type"}</th>
                    <th className="p-2 text-right font-bold">{isAr ? "الصنف" : "Item"}</th>
                    <th className="p-2 text-right font-bold">{isAr ? "المستودع" : "Warehouse"}</th>
                    <th className="p-2 text-right font-bold">{isAr ? "الكمية" : "Qty"}</th>
                    <th className="p-2 text-right font-bold">{isAr ? "ملاحظات" : "Notes"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {movements.map((m) => {
                    const isInbound = m.direction === "INBOUND" || Number(m.baseQtyDelta) >= 0;
                    const stamp = m.createdAtDisplay || formatIsoToDmyTime(m.createdAt);
                    return (
                      <tr key={m.id}>
                        <td className="p-2 font-mono whitespace-nowrap">
                          <bdi dir="ltr">{stamp}</bdi>
                        </td>
                        <td className="p-2 whitespace-nowrap">
                          <span
                            className={`px-2 py-0.5 rounded-full font-extrabold text-[10px] ${isInbound
                              ? "bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300"
                              : "bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300"
                              }`}
                          >
                            {m.directionLabelAr || (isInbound ? "وارد (+)" : "صادر (-)")} • {m.movementType}
                          </span>
                        </td>
                        <td className="p-2 font-bold">
                          <div className="flex items-center gap-2">
                            {m.item && (
                              <ItemMediaControl
                                size="xs"
                                itemId={m.item.id}
                                imageUrl={
                                  m.item.imageUrl ??
                                  items.find((it) => it.id === m.item?.id)?.imageUrl ??
                                  null
                                }
                                itemName={m.item.nameAr}
                                sku={m.item.sku}
                                unitLabel={m.item.baseUnit?.nameAr}
                                canUpload={!readOnly}
                                showQuickActions={false}
                                lang={lang}
                                onImageUpdated={(url) => {
                                  if (!m.item?.id) return;
                                  const targetId = m.item.id;
                                  setItems((prev) =>
                                    prev.map((x) => (x.id === targetId ? { ...x, imageUrl: url } : x))
                                  );
                                  setMovements((prev) =>
                                    prev.map((mv) =>
                                      mv.item?.id === targetId
                                        ? { ...mv, item: { ...mv.item, imageUrl: url } }
                                        : mv
                                    )
                                  );
                                }}
                                onToast={notify}
                              />
                            )}
                            <span>{m.item?.nameAr || "—"}</span>
                          </div>
                        </td>
                        <td className="p-2 text-slate-500">
                          {m.warehouse?.nameAr || "—"}
                        </td>
                        <td className="p-2 font-mono font-bold whitespace-nowrap">
                          <bdi dir="ltr">
                            {isInbound ? "+" : "-"}
                            {fmtNum(Math.abs(Number(m.baseQtyDelta || m.enteredQty)))} {m.item?.baseUnit?.nameAr || m.enteredUnit?.nameAr || ""}
                          </bdi>
                        </td>
                        <td className="p-2 text-slate-500">
                          {m.referenceId ? (
                            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 me-1">
                              <bdi dir="ltr">{m.referenceId}</bdi>
                            </span>
                          ) : null}
                          {m.notes || "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Quick Multi-Unit Stock Movement Bar */}
        {!readOnly && items.length > 0 && (
          <form
            onSubmit={handleRecordMovement}
            className="p-3.5 rounded-xl bg-indigo-50/40 dark:bg-indigo-950/20 border border-indigo-200 dark:border-indigo-900/50 space-y-2.5"
          >
            <div className="font-extrabold flex items-center justify-between gap-2 text-indigo-800 dark:text-indigo-200">
              <span className="inline-flex items-center gap-1.5">
                <ArrowDownUp className="w-4 h-4" />
                <span>{isAr ? "تسجيل حركة مخزنية متعددة الوحدات (توريد / صرف / تسوية)" : "Multi-Unit Stock Movement"}</span>
              </span>
              {activeMovItem && (
                <span className="font-mono text-[11px] bg-white dark:bg-slate-900 px-2 py-0.5 rounded-lg border border-indigo-200 dark:border-indigo-800">
                  {isAr
                    ? `المعادل الأساسي: ${fmtNum(previewBaseQty)} ${activeMovItem.baseUnit?.nameAr || ""}`
                    : `Base Equivalent: ${fmtNum(previewBaseQty)} ${activeMovItem.baseUnit?.nameEn || ""}`}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
              <div className="sm:col-span-2 lg:col-span-2 min-w-0">
                <label htmlFor={`${formUid}-f15`} className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  {isAr ? "الصنف المخزني" : "Inventory Item"}
                </label>
                <select id={`${formUid}-f15`} name="select_field_15"
                  dir={isAr ? "rtl" : "ltr"}
                  aria-label={isAr ? "الصنف المخزني" : "Inventory Item"}
                  title={
                    activeMovItem
                      ? `${activeMovItem.nameAr} (${activeMovItem.sku})`
                      : isAr
                        ? "اختر الصنف"
                        : "Select item"
                  }
                  value={movItemId}
                  onChange={(e) => {
                    setMovItemId(e.target.value);
                    const it = items.find((x) => x.id === e.target.value);
                    if (it) setMovUnitId(it.baseUnitId);
                  }}
                  className="w-full min-h-[40px] min-w-0 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-bold text-right shadow-none focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                >
                  {items.map((it) => (
                    <option key={it.id} value={it.id} title={`${it.nameAr} (${it.sku})`}>
                      {it.nameAr} ({it.sku})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor={`${formUid}-f16`} className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  {isAr ? "نوع الحركة" : "Movement Type"}
                </label>
                <select id={`${formUid}-f16`} name="select_field_16"
                  value={movType}
                  onChange={(e) => setMovType(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  <option value="PURCHASE_IN">{isAr ? "توريد مشتريات (+)" : "Purchase In (+)"}</option>
                  <option value="SALE_OUT">{isAr ? "صرف مبيعات (-)" : "Sale Out (-)"}</option>
                  <option value="ADJUSTMENT_IN">{isAr ? "تسوية بالزيادة (+)" : "Adjustment In (+)"}</option>
                  <option value="ADJUSTMENT_OUT">{isAr ? "تسوية بالعجز (-)" : "Adjustment Out (-)"}</option>
                  <option value="OPENING">{isAr ? "رصيد افتتاحي (+)" : "Opening Stock (+)"}</option>
                </select>
              </div>

              <div>
                <label htmlFor={`${formUid}-f17`} className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  {isAr ? "وحدة القياس" : "Unit"}
                </label>
                <select id={`${formUid}-f17`} name="select_field_17"
                  value={movUnitId}
                  onChange={(e) => setMovUnitId(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  {activeMovItem?.baseUnit && (
                    <option value={activeMovItem.baseUnitId}>
                      {activeMovItem.baseUnit.nameAr} (×1)
                    </option>
                  )}
                  {activeMovItem?.conversions?.map((c) => (
                    <option key={c.id} value={c.unitId}>
                      {c.customUnitLabel || c.unit?.nameAr} (×{c.factorToBase})
                    </option>
                  ))}
                  <option value="OTHER">{isAr ? "➕ وحدة أخرى مخصصة" : "➕ Other / Custom Unit"}</option>
                </select>
              </div>

              <input id={`${formUid}-f37`} name="number_field_37" aria-label={isAr ? "الكمية" : "Qty"}
                type="number"
                step="any"
                min="0.0001"
                required
                value={movQty}
                onChange={(e) => setMovQty(e.target.value)}
                placeholder={isAr ? "الكمية" : "Qty"}
                className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono font-bold"
              />

              <input id={`${formUid}-f38`} name="number_field_38" aria-label={isAr ? "تكلفة الوحدة" : "Unit Cost"}
                type="number"
                step="any"
                min="0"
                value={movUnitCost}
                onChange={(e) => setMovUnitCost(e.target.value)}
                placeholder={isAr ? "تكلفة الوحدة" : "Unit Cost"}
                className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono"
              />

              <input id={`${formUid}-f39`} name="text_field_39" aria-label={isAr ? "رقم السند / المرجع" : "Voucher / Ref #"}
                type="text"
                value={movReference}
                onChange={(e) => setMovReference(e.target.value)}
                placeholder={isAr ? "رقم السند / المرجع" : "Voucher / Ref #"}
                className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono"
              />

              <input id={`${formUid}-f40`} name="text_field_40" aria-label={isAr ? "استلام من: / الجهة / ملاحظات" : "Source / Destination / Notes"}
                type="text"
                value={movNotes}
                onChange={(e) => setMovNotes(e.target.value)}
                placeholder={isAr ? "استلام من: / الجهة / ملاحظات" : "Source / Destination / Notes"}
                className="sm:col-span-2 w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2"
              />

              <CostCenterSelector id={`${formUid}-f41`} name="costcenterselector_field_41" value={movCostCenterId} onChange={setMovCostCenterId} />
              <SaveDraftButton
                module="INVENTORY"
                formType="STOCK_MOVEMENT"
                getTitleAr={() => `مسودة حركة مخزنية (${movType})`}
                getPayload={() => ({ itemId: movItemId, warehouseId: movWarehouseId, movementType: movType, enteredUnitId: movUnitId, enteredQty: Number(movQty) || 0, unitCost: Number(movUnitCost) || 0, costCenterId: movCostCenterId || null })}
                getTotalAmount={() => (Number(movQty) || 0) * (Number(movUnitCost) || 0)}
                onToast={onToast}
              />

              <button
                type="submit"
                disabled={savingMov}
                className="rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-black py-1.5 px-3 disabled:opacity-50"
              >
                {savingMov ? "..." : isAr ? "ترحيل الحركة" : "Post Move"}
              </button>
            </div>

            {movUnitId === "OTHER" && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input id={`${formUid}-f42`} name="text_field_42" aria-label={isAr ? "اسم الوحدة المخصصة..." : "Custom unit name..."}
                  type="text"
                  required
                  value={movCustomUnitLabel}
                  onChange={(e) => setMovCustomUnitLabel(e.target.value)}
                  placeholder={isAr ? "اسم الوحدة المخصصة..." : "Custom unit name..."}
                  className="rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                />
                <input id={`${formUid}-f43`} name="number_field_43" aria-label={isAr ? "معامل التحويل للوحدة الأساسية *" : "Factor to base *"}
                  type="number"
                  step="any"
                  min="0.0001"
                  required
                  value={movCustomFactor}
                  onChange={(e) => setMovCustomFactor(e.target.value)}
                  placeholder={isAr ? "معامل التحويل للوحدة الأساسية *" : "Factor to base *"}
                  className="rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono font-bold"
                />
              </div>
            )}
            {movWarehouseId === "OTHER" && (
              <input id={`${formUid}-f44`} name="text_field_44" aria-label={isAr ? "اسم المستودع المخصص..." : "Custom warehouse name..."}
                type="text"
                required
                value={movCustomWarehouse}
                onChange={(e) => setMovCustomWarehouse(e.target.value)}
                placeholder={isAr ? "اسم المستودع المخصص..." : "Custom warehouse name..."}
                className="w-full rounded-lg border border-indigo-400 bg-white dark:bg-slate-900 px-2.5 py-1.5"
              />
            )}

            {/* Inbound Batch, Expiry, Storage Location & Photo Tracking */}
            <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-6 gap-2 pt-1 border-t border-indigo-200/60 dark:border-indigo-900/50">
              <input
                id={`${formUid}-mov-batch`}
                name="movBatchCode"
                aria-label={isAr ? "رقم التشغيلة / الدفعة" : "Batch Code"}
                type="text"
                value={movBatchCode}
                onChange={(e) => setMovBatchCode(e.target.value)}
                placeholder={isAr ? "رقم التشغيلة / الدفعة" : "Batch / Lot"}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono"
              />
              <input
                id={`${formUid}-mov-expiry`}
                name="movExpiresAt"
                aria-label={isAr ? "تاريخ الانتهاء" : "Expiry Date"}
                type="date"
                value={movExpiresAt}
                onChange={(e) => setMovExpiresAt(e.target.value)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono"
              />
              <input
                id={`${formUid}-mov-zone`}
                name="movWhZone"
                aria-label={isAr ? "المنطقة" : "Zone"}
                type="text"
                value={movWhZone}
                onChange={(e) => setMovWhZone(e.target.value)}
                placeholder={isAr ? "المنطقة (Zone)" : "Zone"}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
              />
              <input
                id={`${formUid}-mov-loc`}
                name="movZoneLocation"
                aria-label={isAr ? "الموقع / الرف" : "Location / Rack"}
                type="text"
                value={movZoneLocation}
                onChange={(e) => setMovZoneLocation(e.target.value)}
                placeholder={isAr ? "الموقع / الرف" : "Location / Rack"}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
              />
              <input
                id={`${formUid}-mov-bin`}
                name="movZoneBin"
                aria-label={isAr ? "الخانة" : "Bin"}
                type="text"
                value={movZoneBin}
                onChange={(e) => setMovZoneBin(e.target.value)}
                placeholder={isAr ? "الخانة (Bin)" : "Bin"}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
              />
              <input
                id={`${formUid}-mov-ship`}
                name="movShipmentRef"
                aria-label={isAr ? "مرجع الشحنة / البيان" : "Shipment Ref"}
                type="text"
                value={movShipmentRef}
                onChange={(e) => setMovShipmentRef(e.target.value)}
                placeholder={isAr ? "مرجع الشحنة / البيان" : "Shipment Ref"}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono"
              />
            </div>

            {["PURCHASE_IN", "ADJUSTMENT_IN", "OPENING"].includes(movType) && (
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1.5">
                  <label htmlFor={`${formUid}-mov-dn`} className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    {isAr ? "سند التسليم:" : "Delivery Note:"}
                  </label>
                  <input
                    id={`${formUid}-mov-dn`}
                    name="movDeliveryNoteRef"
                    type="text"
                    value={movDeliveryNoteRef}
                    onChange={(e) => setMovDeliveryNoteRef(e.target.value)}
                    placeholder={isAr ? "DN-..." : "DN-..."}
                    className="w-28 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-mono"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <label htmlFor={`${formUid}-mov-ord`} className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    {isAr ? "الكمية المطلوبة (للفحص):" : "Ordered Qty:"}
                  </label>
                  <input
                    id={`${formUid}-mov-ord`}
                    name="movOrderedQty"
                    type="number"
                    step="any"
                    value={movOrderedQty}
                    onChange={(e) => setMovOrderedQty(e.target.value)}
                    placeholder="0"
                    className="w-24 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-mono"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <label htmlFor={`${formUid}-mov-img`} className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-700 dark:text-indigo-300">
                    <ImagePlus className="w-3.5 h-3.5" />
                    <span>{uploadingMovImage ? "..." : isAr ? "تحديث صورة الصنف:" : "Update Item Photo:"}</span>
                  </label>
                  <input
                    id={`${formUid}-mov-img`}
                    name="movImageFile"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    disabled={uploadingMovImage}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUploadImageAsset(f, "movement");
                    }}
                    className="text-[10px] file:mr-2 file:py-0.5 file:px-2 file:rounded file:border-0 file:bg-indigo-100 file:text-indigo-700 dark:file:bg-indigo-950 dark:file:text-indigo-200 file:font-bold"
                  />
                  {movImageUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={movImageUrl} alt="Preview" className="w-7 h-7 rounded object-cover border border-indigo-300" />
                  )}
                </div>
              </div>
            )}
          </form>
        )}

        {/* Archive / Zone / Expiry Filter Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-xl bg-slate-100/70 dark:bg-slate-800/50">
          <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
            <span className="font-bold">{isAr ? "إجمالي الأصناف:" : "Total Items:"}</span>
            <span className="font-mono font-black">{items.length}</span>
            <span className="text-[10px] text-slate-400">
              ({isAr ? "النشطة" : "Active"}: {items.filter((i) => i.isActive !== false).length} •{" "}
              {isAr ? "المؤرشفة" : "Archived"}: {items.filter((i) => i.isActive === false).length})
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              id={`${formUid}-zone-filter`}
              name="zoneFilter"
              aria-label={isAr ? "تصفية حسب المنطقة" : "Filter by Zone"}
              value={zoneFilter}
              onChange={(e) => setZoneFilter(e.target.value)}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] font-bold"
            >
              <option value="ALL">{isAr ? "كل المناطق المخزنية" : "All Zones"}</option>
              {Array.from(new Set(items.map((i) => i.whZone).filter((z): z is string => Boolean(z)))).map((z) => (
                <option key={z} value={z}>{z}</option>
              ))}
            </select>
            <select
              id={`${formUid}-expiry-filter`}
              name="expiryFilter"
              aria-label={isAr ? "تصفية حسب الصلاحية" : "Filter by Expiry"}
              value={expiryFilter}
              onChange={(e) => setExpiryFilter(e.target.value)}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] font-bold"
            >
              <option value="ALL">{isAr ? "كل حالات الصلاحية" : "All Shelf-Life"}</option>
              <option value="NEAR_EXPIRY">{isAr ? "قريب الانتهاء (≤ 30 يوم)" : "Near Expiry"}</option>
              <option value="EXPIRED">{isAr ? "منتهي الصلاحية" : "Expired"}</option>
              <option value="FRESH">{isAr ? "صالح" : "Fresh"}</option>
            </select>
            <button
              type="button"
              onClick={() => setShowArchivedItems((p) => !p)}
              className={`px-3 py-1.5 rounded-xl border text-xs font-extrabold transition ${showArchivedItems
                ? "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-700"
                : "bg-slate-200/50 dark:bg-slate-700/50 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-600"
                }`}
            >
              {showArchivedItems
                ? isAr
                  ? "إخفاء الأصناف المؤرشفة"
                  : "Hide Archived Items"
                : isAr
                  ? "إظهار الأصناف المؤرشفة"
                  : "Show Archived Items"}
            </button>
          </div>
        </div>

        {/* Item Master & Compound Stock Balance Table */}
        {items.filter((i) => (showArchivedItems ? true : i.isActive !== false)).length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse">
              <thead>
                <tr className="bg-slate-100 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700">
                  <th className="p-2 w-8 no-print">
                    <BulkTableHeaderCheckbox
                      visibleCount={invBulk.visibleCount}
                      allVisibleSelected={invBulk.allVisibleSelected}
                      someVisibleSelected={invBulk.someVisibleSelected}
                      onToggleAllVisible={invBulk.toggleAllVisible}
                      testId="inventory-table-select-all"
                    />
                  </th>
                  <th className="p-2">{isAr ? "الصنف / SKU" : "Item / SKU"}</th>
                  <th className="p-2">{isAr ? "التصنيف والموقع" : "Category & Location"}</th>
                  <th className="p-2">{isAr ? "الوحدة الأساسية والتحويلات" : "Base Unit & Conversions"}</th>
                  <th className="p-2">{isAr ? "الرصيد والصلاحية (FEFO)" : "Stock & Expiry (FEFO)"}</th>
                  <th className="p-2">{isAr ? "التفصيل المركب للرصيد" : "Compound Breakdown"}</th>
                  {!readOnly && <th className="p-2 no-print">{isAr ? "الإجراءات" : "Actions"}</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                {filteredInventoryItems.map((item) => {
                  const isArchived = item.isActive === false;
                  const isTestItem = isSyntheticTestRecord(item);
                  return (
                    <tr
                      key={item.id}
                      className={`hover:bg-slate-50/50 dark:hover:bg-slate-800/40 transition ${isArchived
                        ? "bg-amber-50/20 dark:bg-amber-950/10 text-slate-500"
                        : ""
                        } ${invBulk.isSelected(item.id) ? "bg-emerald-50/50 dark:bg-emerald-950/20" : ""}`}
                    >
                      <td className="p-2 no-print">
                        <BulkRowCheckbox
                          rowId={item.id}
                          label={item.nameAr}
                          checked={invBulk.isSelected(item.id)}
                          onToggle={invBulk.toggleOne}
                          uidPrefix={`${formUid}-inv`}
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
                            stockLabel={item.compoundBreakdown || `${fmtNum(item.totalBaseQty ?? 0)} ${item.baseUnit?.nameAr || ""}`}
                            priceLabel={
                              Number(item.wholesalePrice || 0) > 0
                                ? `جملة: ${fmtNum(item.wholesalePrice)}`
                                : undefined
                            }
                            secondaryPriceLabel={
                              Number(item.retailPrice || 0) > 0
                                ? `تجزئة: ${fmtNum(item.retailPrice)}`
                                : undefined
                            }
                            canUpload={!readOnly}
                            lang={lang}
                            onImageUpdated={(url) => {
                              setItems((prev) =>
                                prev.map((x) => (x.id === item.id ? { ...x, imageUrl: url } : x))
                              );
                            }}
                            onToast={notify}
                          />
                          <div>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-bold">{item.nameAr}</span>
                              {isArchived && (
                                <span className="px-1.5 py-0.2 rounded text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                                  مؤرشف
                                </span>
                              )}
                              {isTestItem && (
                                <span className="px-1.5 py-0.2 rounded text-[10px] font-bold bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                                  تجريبي
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] font-mono text-slate-400">
                              {item.sku} {item.grade ? `• ${item.grade}` : ""}{" "}
                              {item.origin ? `• ${item.origin}` : ""}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="p-2">
                        <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-bold">
                          {item.category?.nameAr || "عام"}
                        </span>
                        <div className="text-[10px] text-slate-400 mt-0.5">{item.itemType}</div>
                        {item.locationPath && (
                          <div className="inline-flex items-center gap-1 mt-1 px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 text-[10px] font-bold">
                            <MapPin className="w-3 h-3 shrink-0" />
                            <span>{item.locationPath}</span>
                          </div>
                        )}
                      </td>
                      <td className="p-2">
                        <div className="font-bold text-emerald-700 dark:text-emerald-300">
                          {item.baseUnit?.nameAr || "حبة"}
                        </div>
                        {item.conversions && item.conversions.length > 0 && (
                          <div className="flex flex-wrap gap-1 mt-1">
                            {item.conversions.map((c) => (
                              <span
                                key={c.id}
                                className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 text-[10px] font-mono font-bold"
                              >
                                1 {c.customUnitLabel || c.unit?.nameAr} = {c.factorToBase}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="p-2 font-mono font-black">
                        <div>{fmtNum(item.totalBaseQty ?? 0)} {item.baseUnit?.nameAr || ""}</div>
                        {item.expirySummary && item.expirySummary.status !== "NO_EXPIRY" && (
                          <div className="mt-1 flex flex-wrap items-center gap-1 font-sans">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${item.expirySummary.status === "EXPIRED"
                                ? "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200"
                                : item.expirySummary.status === "NEAR_EXPIRY"
                                  ? "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-200"
                                  : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200"
                                }`}
                            >
                              {item.expirySummary.status === "EXPIRED"
                                ? `منتهي (${item.expirySummary.nearestExpiresAt})`
                                : item.expirySummary.status === "NEAR_EXPIRY"
                                  ? `قريب الانتهاء: ${item.expirySummary.nearestExpiresAt} (${item.expirySummary.daysRemaining}ي)`
                                  : `صالح حتى: ${item.expirySummary.nearestExpiresAt}`}
                            </span>
                          </div>
                        )}
                        {item.openLots && item.openLots[0]?.batchCode && (
                          <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                            FEFO Lot: {item.openLots[0].batchCode}
                          </div>
                        )}
                      </td>
                      <td className="p-2">
                        <span className="px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 font-extrabold">
                          {item.compoundBreakdown || `0 ${item.baseUnit?.nameAr || ""}`}
                        </span>
                      </td>
                      {!readOnly && (
                        <td className="p-2 no-print">
                          <ActionOverflowMenu
                            size="xs"
                            align="end"
                            label={isAr ? "خيارات الصنف" : "Item Options"}
                            items={[
                              {
                                id: "edit",
                                label: isAr ? "تعديل بطاقة الصنف" : "Edit Item Card",
                                icon: <Pencil className="w-3.5 h-3.5" />,
                                onClick: () => openEditItemForm(item),
                              },
                              {
                                id: "archive",
                                label: isArchived
                                  ? isAr
                                    ? "استعادة الصنف"
                                    : "Restore Item"
                                  : isAr
                                    ? "أرشفة الصنف"
                                    : "Archive Item",
                                icon: isArchived ? (
                                  <RotateCcw className="w-3.5 h-3.5" />
                                ) : (
                                  <Archive className="w-3.5 h-3.5" />
                                ),
                                tone: isArchived ? "default" : "warning",
                                onClick: () =>
                                  isArchived ? handleRestoreItem(item) : handleArchiveItem(item),
                              },
                              {
                                id: "delete",
                                label: isArchived
                                  ? isAr
                                    ? "حذف نهائي"
                                    : "Delete Permanently"
                                  : isAr
                                    ? "حذف الصنف"
                                    : "Delete Item",
                                icon: <Trash2 className="w-3.5 h-3.5" />,
                                tone: "danger",
                                dividerBefore: true,
                                confirmTitle: `حذف الصنف (${item.nameAr})`,
                                confirmMessage:
                                  "في حال وجود حركات مخزنية أو فواتير مرتبطة بهذا الصنف سيتم أرشفته آلياً حفاظاً على التاريخ المالي.",
                                onClick: () => handleDeleteItem(item, true),
                              },
                            ]}
                          />
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 text-center text-slate-500">
            {isAr
              ? "اضغط «+ إضافة بطاقة صنف» لإنشاء أول صنف متعدد الوحدات (كرتون / ربطة / حبة / وحدة مخصصة)."
              : "Click «+ Add Item Master» to create your first multi-unit inventory item."}
          </div>
        )}

        <StickyBulkActionBar
          selectedCount={invBulk.selectedCount}
          onClearSelection={invBulk.clearSelection}
          busy={bulkInvBusy}
          itemLabelPlural={isAr ? "صنف" : "items"}
          testId="inventory-sticky-bulk-bar"
          actions={[
            {
              id: "inv-pub",
              label: isAr ? "نشر المحدد للعملاء" : "Publish Selected",
              tone: "primary",
              icon: <Send className="w-3.5 h-3.5" />,
              onClick: () => handleBulkInventoryAction("PUBLISH_PORTAL"),
            },
            {
              id: "inv-unpub",
              label: isAr ? "إيقاف النشر للمحدد" : "Unpublish Selected",
              tone: "warning",
              icon: <EyeOff className="w-3.5 h-3.5" />,
              onClick: () => handleBulkInventoryAction("UNPUBLISH_PORTAL"),
            },
            {
              id: "inv-active",
              label: isAr ? "تفعيل المحدد" : "Activate Selected",
              tone: "secondary",
              onClick: () => handleBulkInventoryAction("SET_STATUS", "ACTIVE"),
            },
            {
              id: "inv-archive",
              label: isAr ? "أرشفة / إيقاف المحدد" : "Archive Selected",
              tone: "warning",
              hidden: readOnly,
              onClick: () => handleBulkInventoryAction("SET_STATUS", "ARCHIVED"),
            },
            {
              id: "inv-csv",
              label: isAr ? "تصدير المحدد (CSV)" : "Export CSV",
              tone: "secondary",
              icon: <Download className="w-3.5 h-3.5" />,
              onClick: handleBulkExportInventoryCsv,
            },
            {
              id: "inv-delete",
              label: isAr ? "حذف المحدد" : "Delete Selected",
              tone: "danger",
              icon: <Trash2 className="w-3.5 h-3.5" />,
              hidden: readOnly,
              testId: "inventory-bulk-delete-btn",
              onClick: () => setBulkDeleteOpen(true),
            },
          ]}
        />

        <CatalogBulkDeleteModal
          open={bulkDeleteOpen}
          onClose={() => setBulkDeleteOpen(false)}
          items={filteredInventoryItems
            .filter((i) => invBulk.selectedSet.has(i.id))
            .map((i) => ({ id: i.id, sku: i.sku, nameAr: i.nameAr }))}
          loading={bulkInvBusy}
          onConfirm={handleConfirmBulkDeleteInventory}
        />
        {confirmDialog}
      </div>
    </div>
  );
}
