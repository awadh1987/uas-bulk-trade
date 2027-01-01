"use client";

import React, { useId, useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Download,
  Edit3,
  EyeOff,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react";
import { ActionOverflowMenu } from "@/components/ActionOverflowMenu";
import {
  BulkRowCheckbox,
  BulkSelectMasterBar,
  StickyBulkActionBar,
  useBulkSelection,
} from "@/components/BulkSelectionActionBar";
import { UasDateInput } from "@/components/UasDateInput";
import {
  CATALOG_AVAILABILITY_LABELS,
  PORTAL_GRADE_PRESETS,
  type CatalogAvailabilityStatus,
  type ClientCatalogBoardStats,
  type StaffCatalogBoardItemView,
} from "@/lib/clientPortal/portalTypes";
import type { TenantFormConfig } from "@/lib/clientPortal/portalConfig";
import { getSectorUnitOptions } from "@/lib/sectorTerminology";
import { filterOutSyntheticTestRecords, isSyntheticTestRecord } from "@/lib/testRecordHygiene";
import { formatIsoToDmy, formatMoney, formatRefreshTimestamp } from "@/lib/uiFormatters";
import { CatalogBulkDeleteModal } from "@/components/CatalogBulkDeleteModal";
import { ItemMediaControl } from "@/components/ItemMediaControl";
import { ItemMediaManager } from "@/components/ItemMediaManager";
import type { ItemMediaEntry } from "@/lib/itemMediaTypes";

interface InventorySuggestion {
  id: string;
  sku: string;
  nameAr: string;
  nameEn: string;
  grade: string | null;
  sellPrice: number;
  baseUnitCode: string;
  baseUnitLabel: string;
  imageUrl?: string | null;
}

interface PortalCatalogBoardAdminSectionProps {
  formConfig: TenantFormConfig | null;
  hideTestRecords: boolean;
  onToast: (msg: string) => void;
}

export function PortalCatalogBoardAdminSection({
  formConfig,
  hideTestRecords,
  onToast,
}: PortalCatalogBoardAdminSectionProps) {
  const formUid = useId();
  const [items, setItems] = useState<StaffCatalogBoardItemView[]>([]);
  const [stats, setStats] = useState<ClientCatalogBoardStats | null>(null);
  const [suggestions, setSuggestions] = useState<InventorySuggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState("");
  const [boardSearch, setBoardSearch] = useState("");
  const [publishFilter, setPublishFilter] = useState<"ALL" | "PUBLISHED" | "DRAFT">("ALL");
  const [boardPage, setBoardPage] = useState(1);
  const BOARD_PAGE_SIZE = 100;
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);

  // Batch freshness bar
  const [batchFreshness, setBatchFreshness] = useState("قائمة أسعار اليوم");
  const [batchEffectiveDate, setBatchEffectiveDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [batchValidityNote, setBatchValidityNote] = useState("الأسعار محدثة لهذا اليوم حتى نفاد الكمية");

  // Single Item Form State
  const [editingId, setEditingId] = useState<string | null>(null);
  const [inventoryItemId, setInventoryItemId] = useState("");
  const [sku, setSku] = useState("");
  const [titleAr, setTitleAr] = useState("");
  const defaultSector = "COMMERCIAL" as const;
  const [gradeChoice, setGradeChoice] = useState<string>("درجة أولى");
  const [customGrade, setCustomGrade] = useState("");
  const [categoryLabel, setCategoryLabel] = useState("بضائع الجملة والتجزئة");
  const [unitCode, setUnitCode] = useState("CARTON");
  const [customUnitLabel, setCustomUnitLabel] = useState("");
  const [unitPrice, setUnitPrice] = useState("");
  const [sectorType, setSectorType] = useState<"COMMERCIAL">("COMMERCIAL");
  const [categoryGroup, setCategoryGroup] = useState("GENERAL_COMMERCIAL");
  const [saleMode, setSaleMode] = useState<"BOTH" | "BULK" | "PARTIAL">("BOTH");
  const [partialUnitLabel, setPartialUnitLabel] = useState("");
  const [partialUnitPrice, setPartialUnitPrice] = useState("");
  const [publishedQty, setPublishedQty] = useState("");
  const [availabilityStatus, setAvailabilityStatus] =
    useState<CatalogAvailabilityStatus>("AVAILABLE");
  const [pickupLocation, setPickupLocation] = useState("");
  const [freshnessLabel, setFreshnessLabel] = useState("قائمة أسعار اليوم");
  const [effectiveDate, setEffectiveDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [validityNote, setValidityNote] = useState("");
  const [notes, setNotes] = useState("");
  const [producerCompany, setProducerCompany] = useState("");
  const [countryOfOrigin, setCountryOfOrigin] = useState("");
  const [productionDate, setProductionDate] = useState("");
  const [expiryDate, setExpiryDate] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [mediaGallery, setMediaGallery] = useState<ItemMediaEntry[]>([]);
  const [shortVideoUrl, setShortVideoUrl] = useState<string | null>(null);
  const [videoPosterUrl, setVideoPosterUrl] = useState<string | null>(null);
  const [videoDurationSec, setVideoDurationSec] = useState<number | null>(null);
  const [taxRate, setTaxRate] = useState("");
  const [isPublished, setIsPublished] = useState(true);

  const loadBoard = useCallback(
    async (manual = false) => {
      setLoading(true);
      try {
        const collected: StaffCatalogBoardItemView[] = [];
        let cursor: string | null = null;
        let isFirst = true;

        while (true) {
          const qs = new URLSearchParams({ pageSize: "500" });
          if (cursor) {
            qs.set("cursor", cursor);
            qs.set("skipSuggestions", "true");
          }
          const res = await fetch(`/api/portal-admin/catalog?${qs.toString()}`, { cache: "no-store" });
          if (!res.ok) {
            if (manual && isFirst) onToast("تعذر تحميل لوحة الأصناف والأسعار");
            break;
          }
          const data = (await res.json()) as {
            items?: StaffCatalogBoardItemView[];
            stats?: ClientCatalogBoardStats;
            inventorySuggestions?: InventorySuggestion[];
            nextCursor?: string | null;
            hasMore?: boolean;
          };

          if (isFirst) {
            setStats(data.stats || null);
            setSuggestions(data.inventorySuggestions || []);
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
        if (manual) onToast(`✅ تم تحديث لوحة الأصناف والأسعار (${collected.length} صنف)`);
      } finally {
        setLoading(false);
      }
    },
    [onToast]
  );

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadBoard(false);
    });
    return () => {
      active = false;
    };
  }, [loadBoard]);

  function resetForm() {
    setEditingId(null);
    setInventoryItemId("");
    setSku("");
    setTitleAr("");
    setGradeChoice("درجة أولى");
    setCustomGrade("");
    setCategoryLabel("بضائع الجملة والتجزئة");
    setUnitCode("CARTON");
    setCustomUnitLabel("");
    setUnitPrice("");
    setSectorType(defaultSector);
    setCategoryGroup("GENERAL_COMMERCIAL");
    setSaleMode("BOTH");
    setPartialUnitLabel("");
    setPartialUnitPrice("");
    setPublishedQty("");
    setAvailabilityStatus("AVAILABLE");
    setPickupLocation("");
    setFreshnessLabel(batchFreshness || "قائمة أسعار اليوم");
    setEffectiveDate(batchEffectiveDate || new Date().toISOString().slice(0, 10));
    setValidityNote(batchValidityNote || "");
    setNotes("");
    setProducerCompany("");
    setCountryOfOrigin("");
    setProductionDate("");
    setExpiryDate("");
    setImageUrl("");
    setMediaGallery([]);
    setShortVideoUrl(null);
    setVideoPosterUrl(null);
    setVideoDurationSec(null);
    setTaxRate("");
    setIsPublished(true);
  }

  function startEditItem(it: StaffCatalogBoardItemView) {
    setEditingId(it.id);
    setInventoryItemId(it.inventoryItemId || "");
    setSku(it.sku || "");
    setTitleAr(it.titleAr);
    const isPresetGrade = (PORTAL_GRADE_PRESETS as readonly string[]).includes(it.gradeLabel);
    if (isPresetGrade) {
      setGradeChoice(it.gradeLabel);
      setCustomGrade("");
    } else {
      setGradeChoice("OTHER");
      setCustomGrade(it.gradeLabel);
    }
    setCategoryLabel(it.categoryLabel || "أصناف عامة");
    setUnitCode(it.unitCode === "QAT_BUNCH" ? "CARTON" : it.unitCode || "CARTON");
    setCustomUnitLabel(it.customUnitLabel || "");
    setUnitPrice(String(it.unitPrice || 0));
    setSectorType("COMMERCIAL");
    setCategoryGroup(it.categoryGroup && it.categoryGroup !== "HARVEST" ? it.categoryGroup : "GENERAL_COMMERCIAL");
    setSaleMode(it.saleMode === "BULK" || it.saleMode === "PARTIAL" ? it.saleMode : "BOTH");
    setPartialUnitLabel(it.partialUnitLabel || "");
    setPartialUnitPrice(it.partialUnitPrice ? String(it.partialUnitPrice) : "");
    setPublishedQty(
      it.remainingQty !== null && it.remainingQty !== undefined
        ? String(it.remainingQty)
        : it.publishedQty !== null && it.publishedQty !== undefined
          ? String(it.publishedQty)
          : ""
    );
    setAvailabilityStatus(it.availabilityStatus);
    setPickupLocation(it.pickupLocation || "");
    setFreshnessLabel(it.freshnessLabel || "قائمة أسعار اليوم");
    setEffectiveDate(it.effectiveDate || new Date().toISOString().slice(0, 10));
    setValidityNote(it.validityNote || "");
    setNotes(it.notes || "");
    setProducerCompany(it.producerCompany || "");
    setCountryOfOrigin(it.countryOfOrigin || "");
    setProductionDate(it.productionDate || "");
    setExpiryDate(it.expiryDate || "");
    setImageUrl(it.imageUrl || "");
    setMediaGallery(it.mediaGallery || []);
    setShortVideoUrl(it.shortVideoUrl || null);
    setVideoPosterUrl(it.videoPosterUrl || null);
    setVideoDurationSec(it.videoDurationSec ?? null);
    setTaxRate(it.taxRate !== undefined && it.taxRate !== null ? String(it.taxRate) : "");
    setIsPublished(it.isPublished);
  }

  async function handleSaveItem(e: React.FormEvent, forcePublish?: boolean) {
    e.preventDefault();
    const finalGrade = gradeChoice === "OTHER" ? customGrade.trim() || "فرز خاص" : gradeChoice;
    const uOpt = (formConfig?.unitOptions || []).find((u) => u.code === unitCode);

    setSaving(true);
    try {
      const res = await fetch("/api/portal-admin/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "UPSERT",
          id: editingId || undefined,
          inventoryItemId: inventoryItemId || null,
          sku: sku || null,
          titleAr,
          gradeLabel: finalGrade,
          categoryLabel,
          unitCode,
          unitLabel:
            unitCode === "OTHER"
              ? customUnitLabel.trim() || "أخرى"
              : uOpt?.labelAr || "كرتون",
          customUnitLabel: unitCode === "OTHER" ? customUnitLabel.trim() : null,
          unitPrice: Number(unitPrice || 0),
          sectorType,
          categoryGroup,
          saleMode,
          partialUnitLabel: partialUnitLabel.trim() || null,
          partialUnitPrice: partialUnitPrice !== "" ? Number(partialUnitPrice) : 0,
          publishedQty: publishedQty !== "" ? Number(publishedQty) : null,
          remainingQty: publishedQty !== "" ? Number(publishedQty) : null,
          availabilityStatus,
          pickupLocation: pickupLocation.trim() || null,
          freshnessLabel: freshnessLabel.trim() || "قائمة أسعار اليوم",
          effectiveDate,
          validityNote: validityNote.trim() || null,
          notes: notes.trim() || null,
          producerCompany: producerCompany.trim() || null,
          countryOfOrigin: countryOfOrigin.trim() || null,
          productionDate: productionDate.trim() || null,
          expiryDate: expiryDate.trim() || null,
          imageUrl: imageUrl.trim() || null,
          mediaGallery,
          shortVideoUrl,
          videoPosterUrl,
          videoDurationSec,
          taxRate: taxRate !== "" ? Number(taxRate) : undefined,
          isPublished: forcePublish !== undefined ? forcePublish : isPublished,
        }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) {
        onToast(data.error || "تعذر حفظ بطاقة الصنف");
        return;
      }
      onToast(data.message || "✅ تم حفظ بطاقة الصنف بنجاح");
      resetForm();
      await loadBoard(false);
    } finally {
      setSaving(false);
    }
  }

  async function handleBatchAction(
    action: "PUBLISH" | "UNPUBLISH" | "SEED_FROM_INVENTORY" | "SYNC_FROM_INVENTORY" | "SYNC_FROM_HARVEST" | "SYNC_STOCK",
    ids: string[] = []
  ) {
    setSaving(true);
    try {
      const CHUNK = 500;
      if ((action === "PUBLISH" || action === "UNPUBLISH") && ids.length > CHUNK) {
        let totalUpdated = 0;
        for (let i = 0; i < ids.length; i += CHUNK) {
          const slice = ids.slice(i, i + CHUNK);
          const res = await fetch("/api/portal-admin/catalog", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action,
              ids: slice,
              freshnessLabel: batchFreshness,
              effectiveDate: batchEffectiveDate,
              validityNote: batchValidityNote,
            }),
          });
          const data = (await res.json()) as { updatedCount?: number; error?: string };
          if (!res.ok) {
            onToast(data.error || "تعذر التنفيذ");
            return;
          }
          totalUpdated += Number(data.updatedCount ?? slice.length);
        }
        onToast(
          action === "PUBLISH"
            ? `✅ تم نشر ${totalUpdated} صنفاً على بوابة العملاء بنجاح`
            : `✅ تم إخفاء ${totalUpdated} صنفاً من بوابة العملاء`
        );
        await loadBoard(false);
        return;
      }

      const res = await fetch("/api/portal-admin/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ids,
          freshnessLabel: batchFreshness,
          effectiveDate: batchEffectiveDate,
          validityNote: batchValidityNote,
        }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      onToast(res.ok ? data.message || "✅ تم التنفيذ بنجاح" : data.error || "تعذر التنفيذ");
      if (res.ok) await loadBoard(false);
    } finally {
      setSaving(false);
    }
  }

  async function handleBulkAvailability(
    ids: string[],
    nextAvailability: CatalogAvailabilityStatus
  ) {
    if (ids.length === 0) return;
    setSaving(true);
    try {
      const CHUNK = 500;
      let totalUpdated = 0;
      let lastMsg = "";
      for (let i = 0; i < ids.length; i += CHUNK) {
        const slice = ids.slice(i, i + CHUNK);
        const res = await fetch("/api/portal-admin/catalog", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "BULK_SET_AVAILABILITY",
            ids: slice,
            availabilityStatus: nextAvailability,
          }),
        });
        const data = (await res.json()) as { message?: string; error?: string; updatedCount?: number };
        if (!res.ok) {
          onToast(data.error || "تعذر التحديث");
          return;
        }
        totalUpdated += Number(data.updatedCount ?? slice.length);
        if (data.message) lastMsg = data.message;
      }
      onToast(
        ids.length > CHUNK
          ? `✅ تم تحديث حالة التوفر لعدد ${totalUpdated} صنفاً بنجاح`
          : lastMsg || "✅ تم تحديث حالة التوفر"
      );
      clearCatalogSelection();
      await loadBoard(false);
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmBulkDelete(referencedPolicy: "ARCHIVE" | "SKIP") {
    const ids = selectedCatalogIds;
    if (ids.length === 0) return;
    setSaving(true);
    try {
      const CHUNK = 500;
      let deletedTotal = 0;
      let archivedTotal = 0;
      let skippedTotal = 0;
      let lastMsg = "";
      for (let i = 0; i < ids.length; i += CHUNK) {
        const slice = ids.slice(i, i + CHUNK);
        const res = await fetch("/api/portal-admin/catalog", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "BULK_DELETE",
            ids: slice,
            referencedPolicy,
          }),
        });
        const data = (await res.json()) as {
          message?: string;
          error?: string;
          permanentlyDeletedCount?: number;
          archivedCount?: number;
          skippedCount?: number;
        };
        if (!res.ok) {
          onToast(data.error || "تعذر الحذف");
          return;
        }
        deletedTotal += Number(data.permanentlyDeletedCount ?? 0);
        archivedTotal += Number(data.archivedCount ?? 0);
        skippedTotal += Number(data.skippedCount ?? 0);
        if (data.message) lastMsg = data.message;
      }
      onToast(
        ids.length > CHUNK
          ? `✅ حذف نهائي: ${deletedTotal} • أرشفة: ${archivedTotal} • تخطي: ${skippedTotal}`
          : lastMsg || "✅ تم الحذف بنجاح"
      );
      setBulkDeleteOpen(false);
      clearCatalogSelection();
      await loadBoard(false);
    } finally {
      setSaving(false);
    }
  }

  async function handleQuickAvailabilityChange(
    it: StaffCatalogBoardItemView,
    nextStatus: CatalogAvailabilityStatus
  ) {
    const res = await fetch("/api/portal-admin/catalog", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "UPSERT",
        id: it.id,
        inventoryItemId: it.inventoryItemId,
        sku: it.sku,
        titleAr: it.titleAr,
        gradeLabel: it.gradeLabel,
        categoryLabel: it.categoryLabel,
        unitCode: it.unitCode,
        unitLabel: it.unitLabel,
        customUnitLabel: it.customUnitLabel,
        unitPrice: it.unitPrice,
        availabilityStatus: nextStatus,
        pickupLocation: it.pickupLocation,
        freshnessLabel: it.freshnessLabel,
        effectiveDate: it.effectiveDate,
        validityNote: it.validityNote,
        notes: it.notes,
        isPublished: it.isPublished,
      }),
    });
    if (res.ok) {
      onToast(`✅ تم تحديث توفر (${it.titleAr}) إلى ${CATALOG_AVAILABILITY_LABELS[nextStatus]}`);
      await loadBoard(false);
    }
  }

  async function handleDeleteItem(id: string) {
    const res = await fetch("/api/portal-admin/catalog", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "DELETE", id }),
    });
    const data = (await res.json()) as { message?: string; error?: string };
    onToast(res.ok ? data.message || "تم حذف الصنف" : data.error || "تعذر الحذف");
    if (res.ok) await loadBoard(false);
  }

  const { visible: visibleItems, hiddenCount } = filterOutSyntheticTestRecords(items, hideTestRecords);
  const draftCount = visibleItems.filter((x) => !x.isPublished).length;
  const publishedCount = visibleItems.filter((x) => x.isPublished).length;
  const filteredCatalogItems = useMemo(() => {
    const q = boardSearch.trim().toLowerCase();
    return visibleItems.filter((it) => {
      if (publishFilter === "PUBLISHED" && !it.isPublished) return false;
      if (publishFilter === "DRAFT" && it.isPublished) return false;
      if (q) {
        const hay = `${it.titleAr} ${it.sku || ""} ${it.gradeLabel || ""} ${it.categoryLabel || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [visibleItems, publishFilter, boardSearch]);

  const totalBoardPages = Math.max(1, Math.ceil(filteredCatalogItems.length / BOARD_PAGE_SIZE));
  const safeBoardPage = Math.min(boardPage, totalBoardPages);
  const pagedCatalogItems = useMemo(() => {
    const start = (safeBoardPage - 1) * BOARD_PAGE_SIZE;
    return filteredCatalogItems.slice(start, start + BOARD_PAGE_SIZE);
  }, [filteredCatalogItems, safeBoardPage]);

  const {
    selectedIds: selectedCatalogIds,
    selectedCount: selectedCatalogCount,
    allVisibleSelected: allCatalogSelected,
    someVisibleSelected: someCatalogSelected,
    isSelected: isCatalogSelected,
    toggleOne: toggleCatalogOne,
    toggleAllVisible: toggleAllCatalogVisible,
    clearSelection: clearCatalogSelection,
  } = useBulkSelection(useMemo(() => filteredCatalogItems.map((x) => x.id), [filteredCatalogItems]));

  return (
    <div className="space-y-4" data-testid="staff-portal-catalog-admin">
      {/* Freshness & Batch Publish Control Strip */}
      <div className="p-4 rounded-2xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="font-black text-sm flex items-center gap-1.5 text-emerald-900 dark:text-emerald-200">
              <Sparkles className="w-4 h-4 text-emerald-600" />
              <span>إعداد ونشر قائمة الأصناف والأسعار للعملاء</span>
            </h4>
            <p className="text-[11px] text-slate-500">
              تظهر للعملاء فقط الأصناف المنشورة بالأسعار المحددة وحالة التوفر، مع عزل تام عن أسعار الشراء والتكلفة والهوامش الداخلية.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {lastRefreshedAt && (
              <span className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold">
                {formatRefreshTimestamp(lastRefreshedAt)}
              </span>
            )}
            <button
              type="button"
              disabled={loading || saving}
              onClick={() => void loadBoard(true)}
              className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>تحديث</span>
            </button>
            <button
              type="button"
              disabled={saving}
              data-testid="staff-catalog-sync-inventory-btn"
              onClick={() => void handleBatchAction("SYNC_FROM_INVENTORY")}
              className="px-3 py-1.5 rounded-xl border border-emerald-500 text-emerald-700 dark:text-emerald-300 font-extrabold inline-flex items-center gap-1 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>مزامنة ونشر من المخزون</span>
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleBatchAction("SEED_FROM_INVENTORY")}
              className="px-3 py-1.5 rounded-xl border border-indigo-400 text-indigo-700 dark:text-indigo-300 font-bold inline-flex items-center gap-1 hover:bg-indigo-50 dark:hover:bg-indigo-950/30"
            >
              <Download className="w-3.5 h-3.5" />
              <span>جلب من المخزون كمسودات</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end">
          <div>
            <label htmlFor={`${formUid}-f1`} className="block font-bold mb-1">وسم القائمة / التحديث</label>
            <input id={`${formUid}-f1`} name="text_field_1"
              type="text"
              value={batchFreshness}
              onChange={(e) => setBatchFreshness(e.target.value)}
              placeholder="قائمة أسعار اليوم"
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 font-bold"
            />
          </div>
          <div>
            <label htmlFor={`${formUid}-f2`} className="block font-bold mb-1">
              تاريخ القائمة (يوم/شهر/سنة)
            </label>
            <UasDateInput id={`${formUid}-f2`} name="uasdateinput_field_2" value={batchEffectiveDate} onChange={setBatchEffectiveDate} />
          </div>
          <div>
            <label htmlFor={`${formUid}-f3`} className="block font-bold mb-1">ملاحظة الصلاحية</label>
            <input id={`${formUid}-f3`} name="text_field_3"
              type="text"
              value={batchValidityNote}
              onChange={(e) => setBatchValidityNote(e.target.value)}
              placeholder="مثال: صالحة حتى نفاد الكمية"
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5"
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              disabled={saving || items.length === 0}
              data-testid="staff-catalog-publish-all"
              onClick={() => void handleBatchAction("PUBLISH", items.map((x) => x.id))}
              className="flex-1 px-3 py-2 rounded-xl accent-bg font-extrabold inline-flex items-center justify-center gap-1 disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
              <span>نشر للعملاء ({items.length})</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 text-[11px] font-bold">
          <span className="px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
            منشور للعملاء: {publishedCount}
          </span>
          <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200">
            مسودات غير منشورة: {draftCount}
          </span>
          {stats && (
            <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
              الدرجات: {stats.gradesCount} • المتوفر: {stats.availableCount} • المحدود: {stats.limitedCount}
            </span>
          )}
          {hiddenCount > 0 && hideTestRecords && (
            <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500">
              تم إخفاء {hiddenCount} سجل اختباري
            </span>
          )}
        </div>
      </div>

      {/* Prepare / Grade / Price Item Form */}
      <form
        onSubmit={(e) => void handleSaveItem(e)}
        className="p-4 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <h5 className="font-black text-xs flex items-center gap-1.5">
            <Layers className="w-4 h-4 text-emerald-600" />
            <span>{editingId ? "تعديل بطاقة صنف في اللوحة" : "اضافة صنف للنشر في بوابة العملاء"}</span>
          </h5>
          {editingId && (
            <button
              type="button"
              onClick={resetForm}
              className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold"
            >
              إلغاء التعديل
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
          {suggestions.length > 0 && (
            <div className="sm:col-span-4">
              <label htmlFor={`${formUid}-f4`} className="block font-bold mb-1">اختيار سريع من دليل الأصناف</label>
              <select id={`${formUid}-f4`} name="select_field_4"
                value={inventoryItemId}
                onChange={(e) => {
                  const id = e.target.value;
                  setInventoryItemId(id);
                  const found = suggestions.find((s) => s.id === id);
                  if (found) {
                    setTitleAr(found.nameAr);
                    setSku(found.sku);
                    if (found.grade) {
                      if ((PORTAL_GRADE_PRESETS as readonly string[]).includes(found.grade)) {
                        setGradeChoice(found.grade);
                      } else {
                        setGradeChoice("OTHER");
                        setCustomGrade(found.grade);
                      }
                    }
                    if (found.sellPrice > 0) setUnitPrice(String(found.sellPrice));
                    if (found.baseUnitCode) setUnitCode(found.baseUnitCode.toUpperCase());
                    if (found.imageUrl) setImageUrl(found.imageUrl);
                  }
                }}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
              >
                <option value="">إدخال صنف مخصص / مباشر...</option>
                {suggestions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.nameAr} {s.grade ? `(${s.grade})` : ""}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className={suggestions.length > 0 ? "sm:col-span-4" : "sm:col-span-6"}>
            <label htmlFor={`${formUid}-f5`} className="block font-bold mb-1">اسم الصنف المعروض للعميل *</label>
            <input id={`${formUid}-f5`} name="text_field_5"
              type="text"
              required
              value={titleAr}
              onChange={(e) => setTitleAr(e.target.value)}
              placeholder="مثال: أرز بسمتي درجة أولى - كيس 40 كجم"
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-bold"
            />
          </div>

          <div className="sm:col-span-4">
            <label htmlFor={`${formUid}-f6`} className="block font-bold mb-1">
              الفئة / الدرجة *
            </label>
            <div className="flex gap-1.5">
              <select id={`${formUid}-f6`} name="select_field_6"
                value={gradeChoice}
                onChange={(e) => setGradeChoice(e.target.value)}
                className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
              >
                {PORTAL_GRADE_PRESETS.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
                <option value="OTHER">أخرى (تحديد مخصص)</option>
              </select>
              {gradeChoice === "OTHER" && (
                <input id={`${formUid}-f23`} name="text_field_23" aria-label="الفئة أو الدرجة"
                  type="text"
                  required
                  value={customGrade}
                  onChange={(e) => setCustomGrade(e.target.value)}
                  placeholder="الفئة أو الدرجة..."
                  className="w-32 rounded-xl border border-emerald-400 bg-transparent px-2.5 py-2"
                />
              )}
            </div>
          </div>

          <div className="sm:col-span-3">
            <label htmlFor={`${formUid}-f7`} className="block font-bold mb-1">الوحدة *</label>
            <select id={`${formUid}-f7`} name="select_field_7"
              value={unitCode}
              onChange={(e) => setUnitCode(e.target.value)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
            >
              {getSectorUnitOptions(formConfig?.unitOptions || [], sectorType).map((u) => (
                <option key={u.code} value={u.code}>
                  {u.labelAr}
                </option>
              ))}
            </select>
            {unitCode === "OTHER" && (
              <input id={`${formUid}-f24`} name="text_field_24" aria-label="اخرى: اسم الوحدة المخصصة"
                type="text"
                required
                value={customUnitLabel}
                onChange={(e) => setCustomUnitLabel(e.target.value)}
                placeholder="اخرى: اسم الوحدة المخصصة..."
                className="mt-1.5 w-full rounded-xl border border-emerald-400 bg-transparent px-2.5 py-1.5"
              />
            )}
          </div>

          <div className="sm:col-span-3">
            <label htmlFor={`${formUid}-f8`} className="block font-bold mb-1">سعر الوحدة المعلن (ريال) *</label>
            <input id={`${formUid}-f8`} name="number_field_8"
              type="number"
              required
              min="0"
              step="any"
              value={unitPrice}
              onChange={(e) => setUnitPrice(e.target.value)}
              placeholder="مثال: 5500"
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono font-bold"
            />
          </div>

          <div className="sm:col-span-3">
            <label htmlFor={`${formUid}-f9`} className="block font-bold mb-1">حالة التوفر *</label>
            <select id={`${formUid}-f9`} name="select_field_9"
              value={availabilityStatus}
              onChange={(e) => setAvailabilityStatus(e.target.value as CatalogAvailabilityStatus)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
            >
              <option value="AVAILABLE">متوفر</option>
              <option value="LIMITED">كمية محدودة</option>
              <option value="UNAVAILABLE">غير متوفر</option>
            </select>
          </div>

          <div className="sm:col-span-3">
            <label htmlFor={`${formUid}-f10`} className="block font-bold mb-1">موقع استلام افتراضي (استلام من:)</label>
            <select id={`${formUid}-f10`} name="select_field_10"
              value={pickupLocation}
              onChange={(e) => setPickupLocation(e.target.value)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
            >
              <option value="">حسب اختيار العميل</option>
              {(formConfig?.pickupOptions || [])
                .filter((p) => p.type !== "OTHER")
                .map((p) => (
                  <option key={p.code} value={p.labelAr}>
                    {p.labelAr}
                  </option>
                ))}
            </select>
          </div>

          <div className="sm:col-span-4">
            <label htmlFor={`${formUid}-f11`} className="block font-bold mb-1">وسم القائمة / الطزاجة</label>
            <input id={`${formUid}-f11`} name="text_field_11"
              type="text"
              value={freshnessLabel}
              onChange={(e) => setFreshnessLabel(e.target.value)}
              placeholder="قائمة أسعار اليوم"
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5"
            />
          </div>

          <div className="sm:col-span-4">
            <label htmlFor={`${formUid}-f12`} className="block font-bold mb-1">
              تاريخ القائمة
            </label>
            <UasDateInput id={`${formUid}-f12`} name="uasdateinput_field_12" value={effectiveDate} onChange={setEffectiveDate} />
          </div>

          <div className="sm:col-span-4">
            <label htmlFor={`${formUid}-f13`} className="block font-bold mb-1">ملاحظة الصلاحية / المواصفات</label>
            <input id={`${formUid}-f13`} name="text_field_13"
              type="text"
              value={validityNote}
              onChange={(e) => setValidityNote(e.target.value)}
              placeholder="مثال: صالحة حتى الساعة 6 مساءً"
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5"
            />
          </div>

          <div className="sm:col-span-3">
            <label htmlFor={`${formUid}-f14`} className="block font-bold mb-1">القطاع</label>
            <select id={`${formUid}-f14`} name="select_field_14"
              value={sectorType}
              onChange={() => setSectorType("COMMERCIAL")}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
            >
              <option value="COMMERCIAL">القطاع التجاري</option>
            </select>
          </div>
          <div className="sm:col-span-3">
            <label htmlFor={`${formUid}-f15`} className="block font-bold mb-1">التصنيف التجاري</label>
            <select id={`${formUid}-f15`} name="select_field_15"
              value={categoryGroup}
              onChange={(e) => setCategoryGroup(e.target.value)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
            >
              <option value="GENERAL_COMMERCIAL">تجارة عامة جملة وتجزئة</option>
              <option value="FOOD">مواد غذائية (Food)</option>
              <option value="NON_FOOD">بضائع استهلاكية / غير غذائية</option>
              <option value="FUEL">محروقات ووقود (Fuel)</option>
            </select>
          </div>
          <div className="sm:col-span-3">
            <label htmlFor={`${formUid}-f16`} className="block font-bold mb-1">الكمية المتاحة بالمخزون</label>
            <input id={`${formUid}-f16`} name="number_field_16"
              type="number"
              min="0"
              step="any"
              value={publishedQty}
              onChange={(e) => setPublishedQty(e.target.value)}
              placeholder="مثال: 100 (اختياري)"
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5 font-mono"
            />
          </div>
          <div className="sm:col-span-3">
            <label htmlFor={`${formUid}-f17`} className="block font-bold mb-1">نمط البيع وسعر التجزئة</label>
            <div className="flex gap-1.5">
              <select id={`${formUid}-f17`} name="select_field_17"
                value={saleMode}
                onChange={(e) => setSaleMode(e.target.value as "BOTH" | "BULK" | "PARTIAL")}
                className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 font-bold"
              >
                <option value="BOTH">جملة + تجزئة</option>
                <option value="BULK">جملة فقط</option>
                <option value="PARTIAL">تجزئة/جزئي</option>
              </select>
              <input id={`${formUid}-f25`} name="number_field_25" aria-label="سعر التجزئة"
                type="number"
                min="0"
                step="any"
                value={partialUnitPrice}
                onChange={(e) => setPartialUnitPrice(e.target.value)}
                placeholder="سعر التجزئة"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 font-mono"
              />
            </div>
          </div>
        </div>

        {/* Commercial Product Metadata (Safe Display Fields Only — No Internal Costs) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div>
            <label htmlFor={`${formUid}-f18`} className="block font-bold mb-1">الشركة المنتجة (اختياري)</label>
            <input id={`${formUid}-f18`} name="text_field_18"
              type="text"
              value={producerCompany}
              onChange={(e) => setProducerCompany(e.target.value)}
              placeholder="مثال: هائل سعيد / المراعي"
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5"
            />
          </div>
          <div>
            <label htmlFor={`${formUid}-f19`} className="block font-bold mb-1">بلد المنشأ (اختياري)</label>
            <input id={`${formUid}-f19`} name="text_field_19"
              type="text"
              value={countryOfOrigin}
              onChange={(e) => setCountryOfOrigin(e.target.value)}
              placeholder="مثال: اليمن / السعودية"
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5"
            />
          </div>
          <div>
            <label htmlFor={`${formUid}-f20`} className="block font-bold mb-1">تاريخ الإنتاج (اختياري)</label>
            <UasDateInput id={`${formUid}-f20`} name="uasdateinput_field_20" value={productionDate} onChange={setProductionDate} />
          </div>
          <div>
            <label htmlFor={`${formUid}-f21`} className="block font-bold mb-1">تاريخ الانتهاء (اختياري)</label>
            <UasDateInput id={`${formUid}-f21`} name="uasdateinput_field_21" value={expiryDate} onChange={setExpiryDate} />
          </div>
          <div>
            <label htmlFor={`${formUid}-f22`} className="block font-bold mb-1">نسبة الضريبة %</label>
            <input id={`${formUid}-f22`} name="number_field_22"
              type="number"
              step="any"
              min="0"
              max="100"
              value={taxRate}
              onChange={(e) => setTaxRate(e.target.value)}
              placeholder="0"
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5 font-mono"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2.5">
              <ItemMediaControl
                size="md"
                boardItemId={editingId}
                itemId={inventoryItemId || null}
                scopeKey={sku || "portal_board"}
                imageUrl={imageUrl || null}
                itemName={titleAr || "صنف بوابة العملاء"}
                sku={sku || undefined}
                canUpload
                onImageUpdated={(url) => {
                  setImageUrl(url);
                  if (editingId) {
                    setItems((prev) =>
                      prev.map((x) => (x.id === editingId ? { ...x, imageUrl: url } : x))
                    );
                  }
                }}
                onToast={onToast}
              />
              <div className="text-[11px]">
                <div className="font-extrabold text-slate-700 dark:text-slate-200">
                  صورة الصنف المنشور
                </div>
                <div className="text-slate-400">
                  انقر أو اسحب وأفلت صورة (PNG/JPG/WEBP) للمعاينة أو الاستبدال
                </div>
              </div>
            </div>

            <div className="w-full">
              <ItemMediaManager
                boardItemId={editingId}
                itemId={inventoryItemId || null}
                scopeKey={sku || "portal_board"}
                imageUrl={imageUrl || null}
                mediaGallery={mediaGallery}
                shortVideoUrl={shortVideoUrl}
                videoPosterUrl={videoPosterUrl}
                videoDurationSec={videoDurationSec}
                onChange={(next) => {
                  setImageUrl(next.imageUrl || "");
                  setMediaGallery(next.mediaGallery);
                  setShortVideoUrl(next.shortVideoUrl);
                  setVideoPosterUrl(next.videoPosterUrl);
                  setVideoDurationSec(next.videoDurationSec);
                  if (editingId) {
                    setItems((prev) =>
                      prev.map((x) =>
                        x.id === editingId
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
                onToast={onToast}
              />
            </div>

            <label className="inline-flex items-center gap-2 font-bold cursor-pointer">
              <input id={`${formUid}-f26`} name="checkbox_field_26"
                type="checkbox"
                checked={isPublished}
                onChange={(e) => setIsPublished(e.target.checked)}
              />
              <span>نشر مباشرة للعملاء في بوابة العملاء (إزالة التحديد يحفظه كمسودة)</span>
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={(e) => void handleSaveItem(e, false)}
              className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold disabled:opacity-50"
            >
              حفظ كمسودة
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{isPublished ? "حفظ ونشر للعملاء" : "حفظ البطاقة"}</span>
            </button>
          </div>
        </div>
      </form>

      {/* Prepared & Published Board List + Bulk Selection */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2" />
            <input
              id={`${formUid}-board-search`}
              name="board_search"
              aria-label="بحث في أصناف بوابة العملاء"
              type="text"
              value={boardSearch}
              onChange={(e) => setBoardSearch(e.target.value)}
              placeholder="بحث بالاسم أو SKU أو الفئة في لوحة البوابة..."
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pr-8 pl-3 py-1.5 text-xs"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {[
              { id: "ALL" as const, label: `الكل (${visibleItems.length})` },
              { id: "PUBLISHED" as const, label: `منشور (${publishedCount})` },
              { id: "DRAFT" as const, label: `مسودات (${draftCount})` },
            ].map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => setPublishFilter(pill.id)}
                className={`px-2.5 py-1 rounded-xl font-bold transition ${
                  publishFilter === pill.id
                    ? "accent-bg shadow-sm"
                    : "border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
              >
                {pill.label}
              </button>
            ))}
          </div>
        </div>

        <BulkSelectMasterBar
          visibleCount={filteredCatalogItems.length}
          selectedCount={selectedCatalogCount}
          allVisibleSelected={allCatalogSelected}
          someVisibleSelected={someCatalogSelected}
          onToggleAllVisible={toggleAllCatalogVisible}
          onClearSelection={clearCatalogSelection}
          itemLabelPlural="صنف"
          testIdPrefix="catalog-board"
        />

        {filteredCatalogItems.length === 0 ? (
          <div className="p-6 rounded-2xl bg-slate-50 dark:bg-slate-800/40 text-center text-slate-500">
            لا توجد أصناف معدة في لوحة بوابة العملاء حالياً. استخدم النموذج أعلاه أو استورد مسودات من المخزون.
          </div>
        ) : (
          pagedCatalogItems.map((it) => {
            const isTestRow = isSyntheticTestRecord(it);
            const checked = isCatalogSelected(it.id);
            return (
              <div
                key={it.id}
                className={`p-3.5 rounded-2xl border bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-3 transition ${
                  checked
                    ? "border-emerald-500 ring-1 ring-emerald-500/30 bg-emerald-50/30 dark:bg-emerald-950/20"
                    : "border-slate-200 dark:border-slate-700"
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <div className="pt-1">
                    <BulkRowCheckbox
                      rowId={it.id}
                      label={it.titleAr}
                      checked={checked}
                      onToggle={toggleCatalogOne}
                      uidPrefix={formUid}
                      testId={`catalog-row-check-${it.id}`}
                    />
                  </div>
                  <ItemMediaControl
                    size="md"
                    boardItemId={it.id}
                    itemId={it.inventoryItemId}
                    imageUrl={it.imageUrl}
                    mediaGallery={it.mediaGallery}
                    shortVideoUrl={it.shortVideoUrl}
                    videoPosterUrl={it.videoPosterUrl}
                    videoDurationSec={it.videoDurationSec}
                    itemName={it.titleAr}
                    sku={it.sku}
                    categoryLabel={it.gradeLabel}
                    unitLabel={it.displayUnitLabel}
                    stockLabel={`${it.availabilityLabelAr}${it.remainingQty !== null && it.remainingQty !== undefined ? ` (${it.remainingQty})` : ""}`}
                    priceLabel={`${formatMoney(it.unitPrice, it.currency)} / ${it.displayUnitLabel}`}
                    secondaryPriceLabel={
                      Number(it.partialUnitPrice || 0) > 0
                        ? `تجزئة: ${formatMoney(Number(it.partialUnitPrice), it.currency)}`
                        : undefined
                    }
                    canUpload
                    onImageUpdated={(url) => {
                      setItems((prev) =>
                        prev.map((x) =>
                          x.id === it.id ||
                          (it.inventoryItemId && x.inventoryItemId === it.inventoryItemId)
                            ? { ...x, imageUrl: url }
                            : x
                        )
                      );
                    }}
                    onToast={onToast}
                  />
                  <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-black text-sm">{it.titleAr}</span>
                    {it.sectorType === "COMMERCIAL" && (
                      <span className="px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-200 font-bold text-[10px]">
                        القطاع التجاري
                      </span>
                    )}
                    {it.remainingQty !== null && it.remainingQty !== undefined && (
                      <span className="px-2 py-0.5 rounded-full bg-sky-100 dark:bg-sky-950 text-sky-800 dark:text-sky-200 font-mono font-bold text-[10px]">
                        المتبقي: {it.remainingQty}
                      </span>
                    )}
                    <span className="px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-200 font-bold text-[10px]">
                      {it.gradeLabel}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full font-extrabold text-[10px] ${it.availabilityStatus === "AVAILABLE"
                        ? "bg-emerald-100 text-emerald-700"
                        : it.availabilityStatus === "LIMITED"
                          ? "bg-amber-100 text-amber-800"
                          : "bg-rose-100 text-rose-700"
                        }`}
                    >
                      {it.availabilityLabelAr}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${it.isPublished
                        ? "bg-emerald-600 text-white"
                        : "bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                        }`}
                    >
                      {it.isPublished ? "منشور للعملاء" : "مسودة داخلية"}
                    </span>
                    {isTestRow && (
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 text-[10px] font-bold">
                        سجل اختباري
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-3 text-[11px] text-slate-500">
                    <span>
                      السعر:{" "}
                      <strong className="text-emerald-700 dark:text-emerald-300 font-mono">
                        {formatMoney(it.unitPrice, it.currency)} / {it.displayUnitLabel}
                      </strong>
                    </span>
                    <span>• الوسم: {it.freshnessLabel}</span>
                    {it.effectiveDateDmy && (
                      <span className="font-mono">
                        • <bdi dir="ltr">{formatIsoToDmy(it.effectiveDate)}</bdi>
                      </span>
                    )}
                    {it.pickupLocation && <span>• استلام من: {it.pickupLocation}</span>}
                    {it.validityNote && <span>• ({it.validityNote})</span>}
                  </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      void handleBatchAction(it.isPublished ? "UNPUBLISH" : "PUBLISH", [it.id])
                    }
                    className={`px-3 py-1.5 rounded-xl font-bold inline-flex items-center gap-1 ${it.isPublished
                      ? "border border-slate-300 dark:border-slate-700"
                      : "accent-bg"
                      }`}
                  >
                    {it.isPublished ? (
                      <>
                        <EyeOff className="w-3.5 h-3.5" />
                        <span>إيقاف النشر</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>نشر للعملاء</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => startEditItem(it)}
                    className="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>تعديل</span>
                  </button>
                  <ActionOverflowMenu
                    size="sm"
                    align="end"
                    items={[
                      {
                        id: "avail-ok",
                        label: "تعيين الحالة: متوفر",
                        hidden: it.availabilityStatus === "AVAILABLE",
                        onClick: () => handleQuickAvailabilityChange(it, "AVAILABLE"),
                      },
                      {
                        id: "avail-lim",
                        label: "تعيين الحالة: كمية محدودة",
                        hidden: it.availabilityStatus === "LIMITED",
                        onClick: () => handleQuickAvailabilityChange(it, "LIMITED"),
                      },
                      {
                        id: "avail-no",
                        label: "تعيين الحالة: غير متوفر",
                        tone: "warning",
                        hidden: it.availabilityStatus === "UNAVAILABLE",
                        onClick: () => handleQuickAvailabilityChange(it, "UNAVAILABLE"),
                      },
                      {
                        id: "delete",
                        label: "حذف الصنف من اللوحة",
                        icon: <Trash2 className="w-3.5 h-3.5" />,
                        tone: "danger",
                        dividerBefore: true,
                        confirmTitle: `حذف (${it.titleAr})`,
                        confirmMessage: "هل تريد حذف هذه البطاقة من لوحة الأسعار؟",
                        onClick: () => handleDeleteItem(it.id),
                      },
                    ]}
                  />
                </div>
              </div>
            );
          })
        )}

        {totalBoardPages > 1 && (
          <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/50 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-slate-500 font-bold">
              عرض {(safeBoardPage - 1) * BOARD_PAGE_SIZE + 1}–{Math.min(safeBoardPage * BOARD_PAGE_SIZE, filteredCatalogItems.length)} من إجمالي {filteredCatalogItems.length.toLocaleString("en-US")} صنف (تحديد الكل يشمل كافة الصفحات)
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={safeBoardPage <= 1}
                onClick={() => setBoardPage(Math.max(1, safeBoardPage - 1))}
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold disabled:opacity-40"
              >
                السابق
              </button>
              <span className="px-2 font-mono font-bold">
                {safeBoardPage} / {totalBoardPages}
              </span>
              <button
                type="button"
                disabled={safeBoardPage >= totalBoardPages}
                onClick={() => setBoardPage(Math.min(totalBoardPages, safeBoardPage + 1))}
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold disabled:opacity-40"
              >
                التالي
              </button>
            </div>
          </div>
        )}

        <StickyBulkActionBar
          selectedCount={selectedCatalogCount}
          onClearSelection={clearCatalogSelection}
          busy={saving}
          itemLabelPlural="صنف"
          testId="catalog-sticky-bulk-bar"
          actions={[
            {
              id: "bulk-publish",
              label: `نشر المحدد للعملاء (${selectedCatalogCount})`,
              tone: "primary",
              icon: <Send className="w-3.5 h-3.5" />,
              testId: "catalog-bulk-publish-btn",
              onClick: async () => {
                await handleBatchAction("PUBLISH", selectedCatalogIds);
                clearCatalogSelection();
              },
            },
            {
              id: "bulk-unpublish",
              label: `إيقاف النشر للمحدد (${selectedCatalogCount})`,
              tone: "warning",
              icon: <EyeOff className="w-3.5 h-3.5" />,
              testId: "catalog-bulk-unpublish-btn",
              onClick: async () => {
                await handleBatchAction("UNPUBLISH", selectedCatalogIds);
                clearCatalogSelection();
              },
            },
            {
              id: "bulk-avail-ok",
              label: "متوفر",
              tone: "secondary",
              onClick: () => handleBulkAvailability(selectedCatalogIds, "AVAILABLE"),
            },
            {
              id: "bulk-avail-lim",
              label: "كمية محدودة",
              tone: "secondary",
              onClick: () => handleBulkAvailability(selectedCatalogIds, "LIMITED"),
            },
            {
              id: "bulk-avail-no",
              label: "غير متوفر",
              tone: "secondary",
              onClick: () => handleBulkAvailability(selectedCatalogIds, "UNAVAILABLE"),
            },
            {
              id: "bulk-delete",
              label: "حذف المحدد",
              tone: "danger",
              icon: <Trash2 className="w-3.5 h-3.5" />,
              testId: "portal-catalog-bulk-delete-btn",
              onClick: () => setBulkDeleteOpen(true),
            },
          ]}
        />

        <CatalogBulkDeleteModal
          open={bulkDeleteOpen}
          onClose={() => setBulkDeleteOpen(false)}
          items={visibleItems
            .filter((i) => selectedCatalogIds.includes(i.id))
            .map((i) => ({ id: i.id, sku: i.sku, nameAr: i.titleAr }))}
          loading={saving}
          onConfirm={handleConfirmBulkDelete}
        />
      </div>
    </div>
  );
}
