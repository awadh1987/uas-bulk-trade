"use client";

type UasProject = { id: string; code?: string; name: string; nameAr?: string; nameEn?: string; type?: string; parentProjectId?: string; estimatedValue?: number; plannedHarvests?: number; notes?: string; spentAmount?: number; revenueAmount?: number; harvests: string[]; harvestCycles?: Array<{ id: string; name: string; sortOrder: number; isLocked: boolean }>; subProjects?: Array<{ id: string; code?: string; nameAr: string; nameEn?: string; budget?: number; status?: string; notes?: string }> };

import React, { useId, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { AlertTriangle, Boxes, Layers, Pencil, Plus, RefreshCw, ScanBarcode, Truck } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { SlideOverDrawer } from "@/components/SlideOverDrawer";
import { SelectWithOther } from "@/components/SelectWithOther";
import { MultiUnitInventoryPanel } from "@/components/MultiUnitInventoryPanel";
import { BarcodeControlPanel } from "@/components/barcode/BarcodeControlPanel";
import { fmtNum } from "@/lib/formulas";
type ReconciliationStatus = "MATCHED" | "DEPLETED" | "SHORTAGE";
import { getSectorTerms, isHarvestSector, type TradingSectorMode } from "@/lib/sectorTerminology";
import type { InventorySectionId } from "@/lib/tenant/workspaceRoutes";
import type { UasInventoryBatch, UasSaleTransaction } from "@/types/uas";
import { formatRefreshTimestamp } from "@/lib/uiFormatters";

const CommercialCatalogControlPanel = dynamic(
  () => import("@/components/CommercialCatalogControlPanel").then((m) => m.CommercialCatalogControlPanel),
  { ssr: false }
);
const CommercialCore2OpsPanel = dynamic(
  () => import("@/components/CommercialCore2OpsPanel").then((m) => m.CommercialCore2OpsPanel),
  { ssr: false }
);

type InventoryPayload = {
  projectId: string;
  subProjectId?: string | null;
  harvest: string;
  grade: string;
  harvestedBundles: number;
  shrinkageBundles: number;
  notes: string;
};

interface InventoryTabProps {
  projects: UasProject[];
  inventoryBatches: UasInventoryBatch[];
  sales: UasSaleTransaction[];
  sector?: TradingSectorMode;
  initialSection?: InventorySectionId;
  onSectionChange?: (section: InventorySectionId) => void;
  readOnly?: boolean;
  canEditRecords?: boolean;
  onAddInventoryBatch: (payload: InventoryPayload) => Promise<boolean>;
  onEditInventoryBatch?: (payload: InventoryPayload & { id: string }) => Promise<boolean>;
  onRefreshState?: () => Promise<void>;
  onToast?: (msg: string) => void;
}

export function InventoryTab({
  projects,
  inventoryBatches,
  sales,
  sector = "COMMERCIAL",
  initialSection = "items",
  onSectionChange,
  readOnly = false,
  canEditRecords = false,
  onAddInventoryBatch,
  onEditInventoryBatch,
  onRefreshState,
  onToast,
}: InventoryTabProps) {
  const formUid = useId();
  const isHarvest = isHarvestSector(sector);
  const terms = getSectorTerms(sector, "ar");
  const [internalSection, setInternalSection] = useState<InventorySectionId>(initialSection);
  const section: InventorySectionId = onSectionChange ? initialSection : internalSection;

  const selectSection = (next: InventorySectionId) => {
    setInternalSection(next);
    if (typeof window !== "undefined") {
      try {
        window.sessionStorage.setItem("uas_inventory_section", next);
      } catch {
        // ignore
      }
    }
    onSectionChange?.(next);
  };
  const [projectId, setProjectId] = useState(projects[0]?.id || "");
  const activeProj = projects.find((p) => p.id === projectId) || projects[0];
  const [harvest, setHarvest] = useState(activeProj?.harvests[0] || terms.defaultCycleName);
  const [subProjectId, setSubProjectId] = useState<string>("");
  const [grade, setGrade] = useState("صنف جملة ممتاز");
  const [harvestedBundles, setHarvestedBundles] = useState("250");
  const [shrinkageBundles, setShrinkageBundles] = useState("5");
  const [notes, setNotes] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [showBarcodePanel, setShowBarcodePanel] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [syncingCatalog, setSyncingCatalog] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState("");

  const handleSyncCatalogFromHarvest = async () => {
    setSyncingCatalog(true);
    try {
      const res = await fetch("/api/portal-admin/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "SYNC_FROM_INVENTORY", publishImmediately: true }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      onToast?.(res.ok ? data.message || "✅ تم نشر ومزامنة المخزون والأسعار للعملاء" : data.error || "تعذر المزامنة");
    } catch {
      onToast?.("تعذر الاتصال بالخادم أثناء مزامنة قائمة الأصناف والأسعار");
    } finally {
      setSyncingCatalog(false);
    }
  };

  const handleRefreshHarvest = async () => {
    if (!onRefreshState) return;
    setRefreshing(true);
    try {
      await onRefreshState();
      setLastRefreshedAt(new Date().toISOString());
      onToast?.("✅ تم تحديث مطابقة دفعات المخزون بنجاح");
    } catch {
      onToast?.("تعذر تحديث بيانات المخزون");
    } finally {
      setRefreshing(false);
    }
  };

  const reconciliation = useMemo(
    () => ({ rows: [] as Array<{ batch: { id: string; projectId?: string; subProjectId?: string | null; harvest: string; grade: string; harvestedBundles: number; shrinkageBundles: number; notes: string }; harvestedBundles: number; shrinkageBundles: number; usableBundles: number; soldBundles: number; remainingBundles: number; shortageBundles: number; status: ReconciliationStatus; deficitBundles: number; matchedSalesCount: number }>, unmatchedSales: [] as Array<{ key: string; harvest: string; grade: string; soldBundles: number; salesCount: number }>, unmatchedSalesGroups: [] as Array<{ key: string; projectId?: string; harvest: string; grade: string; soldBundles: number; salesCount: number; saleCount: number }>, summary: { totalHarvestedBundles: 0, totalShrinkageBundles: 0, totalUsableBundles: 0, totalSoldBundles: 0, totalRemaining: 0, totalRemainingBundles: 0, totalHarvested: 0, totalMatchedSold: 0, totalShrinkage: 0, totalUnmatchedSold: 0, totalShortage: 0, shortageCount: 0, shortageBatchCount: 0, depletedCount: 0, matchedCount: 0 } }),
    [inventoryBatches, sales]
  );

  function renderReconciliationBadge(status: ReconciliationStatus, remaining: number, shortage: number) {
    if (status === "SHORTAGE") {
      return (
        <span className="inline-flex flex-wrap items-center gap-1 max-w-full px-2.5 py-1 rounded-lg bg-rose-100 dark:bg-rose-950/50 text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800 font-bold text-[11px] leading-snug whitespace-normal break-words">
          <span>عجز / تجاوز الوارد</span>
          <bdi dir="ltr" className="tabular-nums font-mono">(-{fmtNum(shortage)})</bdi>
        </span>
      );
    }
    if (status === "DEPLETED") {
      return (
        <span className="inline-flex flex-wrap items-center gap-1 max-w-full px-2.5 py-1 rounded-lg bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-800 font-bold text-[11px] leading-snug whitespace-normal break-words">
          <span>نفدت الكمية</span>
          <bdi dir="ltr" className="tabular-nums font-mono">(0)</bdi>
        </span>
      );
    }
    return (
      <span className="inline-flex flex-wrap items-center gap-1 max-w-full px-2.5 py-1 rounded-lg bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800 font-bold text-[11px] leading-snug whitespace-normal break-words">
        <span>مطابق (متوفر:</span>
        <bdi dir="ltr" className="tabular-nums font-mono">{fmtNum(remaining)})</bdi>
      </span>
    );
  }

  function handleProjChange(nextPid: string) {
    setProjectId(nextPid);
    setSubProjectId("");
    const p = projects.find((x) => x.id === nextPid);
    if (p && p.harvests.length > 0) setHarvest(p.harvests[0]);
  }

  function openCreateDrawer() {
    setEditingId(null);
    const defProj = projects[0];
    setProjectId(defProj?.id || "");
    setSubProjectId("");
    setHarvest(defProj?.harvests[0] || terms.defaultCycleName);
    setGrade("صنف جملة ممتاز");
    setHarvestedBundles("250");
    setShrinkageBundles("5");
    setNotes("");
    setDrawerOpen(true);
  }

  function openEditDrawer(b: UasInventoryBatch) {
    setEditingId(b.id);
    setProjectId("");
    setSubProjectId("");
    setHarvest(b.harvest);
    setGrade(b.grade);
    setHarvestedBundles(String(b.harvestedBundles));
    setShrinkageBundles(String(b.shrinkageBundles));
    setNotes(b.notes || "");
    setDrawerOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const pid = activeProj?.id || projectId;
    const harv =
      activeProj?.harvests.includes(harvest) ? harvest : activeProj?.harvests[0] || terms.defaultCycleName;
    const payload: InventoryPayload = {
      projectId: pid,
      subProjectId: subProjectId || undefined,
      harvest: harv,
      grade,
      harvestedBundles: Number(harvestedBundles) || 0,
      shrinkageBundles: Number(shrinkageBundles) || 0,
      notes: notes.trim(),
    };
    const ok =
      editingId && onEditInventoryBatch
        ? await onEditInventoryBatch({ id: editingId, ...payload })
        : await onAddInventoryBatch(payload);
    if (ok) {
      setEditingId(null);
      setNotes("");
      setDrawerOpen(false);
    }
  }

  return (
    <section className="space-y-5">
      {/* Unified Inventory Domain Tabs: Items & Warehouses | Catalog & Pricing | Fulfillment & Dispatch */}
      <div className="card-surface rounded-2xl p-2 border border-slate-200 dark:border-slate-800 no-print">
        <div className="flex flex-wrap items-center gap-1.5 ps-2 pe-2 text-xs font-extrabold">
          {[
            { id: "items" as const, label: "الأصناف والمستودعات", Icon: Boxes, testId: "inventory-tab-items" },
            { id: "catalog" as const, label: "الكتالوج والتسعير", Icon: Layers, testId: "inventory-tab-catalog" },
            { id: "fulfillment" as const, label: "التجهيز والشحن والمرتجعات", Icon: Truck, testId: "inventory-tab-fulfillment" },
          ].map(({ id, label, Icon, testId }) => (
            <button
              key={id}
              type="button"
              data-testid={testId}
              onClick={() => selectSection(id)}
              className={`px-3.5 py-2 rounded-xl inline-flex items-center gap-1.5 transition ${
                section === id
                  ? "accent-bg shadow-sm"
                  : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      {section === "catalog" ? (
        <div data-testid="inventory-screen-catalog-pricing" className="space-y-4 text-xs">
          <div className="card-surface rounded-2xl p-4 border border-emerald-300/70 dark:border-emerald-800/60 bg-gradient-to-l from-emerald-50/70 via-white to-sky-50/40 dark:from-emerald-950/30 dark:via-slate-900 dark:to-slate-900 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Layers className="w-5 h-5 text-emerald-600" />
                <h2 className="text-base font-black text-slate-900 dark:text-white">
                  الكتالوج والتسعير الموحد
                </h2>
                <span className="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-200 font-bold text-[10px]">
                  <bdi dir="ltr">ItemUnitConversion</bdi>
                </span>
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-300">
                إدارة الأصناف المنشورة لبوابة العملاء، أسعار الجملة والتجزئة والوحدات، الاستيراد الجماعي، وربط الوسائط وأرصدة المستودعات.
              </p>
            </div>
          </div>
          <CommercialCatalogControlPanel
            onRefreshParent={onRefreshState}
            onToast={onToast}
          />
        </div>
      ) : section === "fulfillment" ? (
        <div data-testid="inventory-screen-fulfillment" className="space-y-4 text-xs">
          <div className="card-surface rounded-2xl p-4 border border-indigo-300/70 dark:border-indigo-800/60 bg-gradient-to-l from-indigo-50/70 via-white to-amber-50/40 dark:from-indigo-950/30 dark:via-slate-900 dark:to-slate-900 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Truck className="w-5 h-5 text-indigo-600" />
                <h2 className="text-base font-black text-slate-900 dark:text-white">
                  التجهيز والشحن والمرتجعات (Fulfillment &amp; Dispatch)
                </h2>
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-300">
                فرز الطلبات، أوامر الشراء واستلام المستودع (<bdi dir="ltr">PO / GRN</bdi>)، التجهيز والصرف، رحلات التوصيل وإثبات التسليم (<bdi dir="ltr">POD</bdi>)، والمرتجعات.
              </p>
            </div>
          </div>
          <CommercialCore2OpsPanel
            onOpenCatalogPricing={() => selectSection("catalog")}
            onToast={onToast || (() => undefined)}
            onRefreshState={onRefreshState}
          />
        </div>
      ) : (
        <>
      {/* Phase 3: Item Master Data & Multi-Unit Inventory Panel */}
      <MultiUnitInventoryPanel
        sectorFilter={isHarvest ? "HARVEST" : "COMMERCIAL"}
        readOnly={readOnly}
        onRefreshState={onRefreshState}
        onToast={onToast}
      />

      {!isHarvest && (
        <div
          data-testid="inventory-core2-inbound-banner"
          className="card-surface rounded-2xl p-4 border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/50 dark:bg-emerald-950/20 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="space-y-0.5">
            <h3 className="text-xs font-extrabold text-emerald-900 dark:text-emerald-200">
              استلام البضائع والتسويات المخزنية مرتبط بمحرك التجهيز والشحن الموحد (GRN &amp; Stock Buckets)
            </h3>
            <p className="text-[11px] text-emerald-800/80 dark:text-emerald-300/80">
              تم إحالة نموذج الدفعات اليدوية القديم للتقاعد في الوضع التجاري؛ جميع استلامات الوارد (GRN) وتسويات الفاقد والتالف تُرحّل آلياً بأرصدة متوازنة وقيود محاسبية مزدوجة.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowBarcodePanel((v) => !v)}
              className="px-3.5 py-2 rounded-xl border border-emerald-500 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100/60 dark:hover:bg-emerald-950/40 text-xs font-extrabold inline-flex items-center gap-1.5"
            >
              <ScanBarcode className="w-4 h-4" />
              <span>{showBarcodePanel ? "إخفاء مركز الباركود" : "مركز الباركود والملصقات"}</span>
            </button>
            <button
              type="button"
              onClick={() => selectSection("fulfillment")}
              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold shadow-sm shrink-0"
            >
              فتح محرك الوارد والصادر (GRN)
            </button>
          </div>
        </div>
      )}

      {!isHarvest && showBarcodePanel && (
        <BarcodeControlPanel
          readOnly={readOnly}
          onRefreshParent={onRefreshState}
          onToast={onToast}
        />
      )}

      {isHarvest && (
        <SlideOverDrawer
          open={drawerOpen && !readOnly}
          onClose={() => {
            setEditingId(null);
            setDrawerOpen(false);
          }}
          title={editingId ? "تعديل دفعة مخزون" : "تسجيل دفعة مخزون"}
          subtitle="تسجيل الكميات الواردة والفاقد والتوزيع لكل صنف ودفعة"
        >
        <form onSubmit={handleSubmit} className="space-y-3 text-xs">
          <div>
            <label htmlFor={`${formUid}-f1`} className="block font-semibold mb-1">المشروع</label>
            <select id={`${formUid}-f1`} name="select_field_1"
              value={activeProj?.id || ""}
              onChange={(e) => handleProjChange(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor={`${formUid}-f2`} className="block font-semibold">القطاع / المشروع الفرعي (Cost Center)</label>
              <span className="text-[10px] text-slate-400">اختياري</span>
            </div>
            <select id={`${formUid}-f2`} name="select_field_2"
              value={subProjectId}
              onChange={(e) => setSubProjectId(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            >
              <option value="">-- بدون تحديد قطاع فرعي --</option>
              {(activeProj?.subProjects || []).map((sp) => (
                <option key={sp.id} value={sp.id}>
                  {sp.code ? `${sp.code} • ${sp.nameAr}` : sp.nameAr}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${formUid}-f3`} className="block font-semibold mb-1">{terms.cycleLabel}</label>
            <SelectWithOther id={`${formUid}-f3`} name="selectwithother_field_3"
              value={harvest}
              onChange={setHarvest}
              options={activeProj?.harvests || []}
              otherOptionLabel={terms.customCycleOption}
              customPlaceholder={terms.customCyclePlaceholder}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            />
          </div>
          <div>
            <label htmlFor={`${formUid}-f4`} className="block font-semibold mb-1">{terms.gradeLabel}</label>
            <SelectWithOther id={`${formUid}-f4`} name="selectwithother_field_4"
              value={grade}
              onChange={setGrade}
              options={[
                { value: "صنف جملة ممتاز", label: "صنف جملة ممتاز" },
                { value: "درجة أولى", label: "درجة أولى" },
                { value: "درجة ثانية", label: "درجة ثانية" },
                { value: "عبوات تجزئة", label: "عبوات تجزئة" },
                { value: "مختلط", label: "مختلط (جملة وتجزئة)" },
              ]}
              otherOptionLabel="صنف / فئة مخصصة"
              customPlaceholder="أدخل اسم الصنف أو الفئة المخصصة..."
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor={`${formUid}-f5`} className="block font-semibold mb-1">{terms.inboundQtyLabel}</label>
              <input id={`${formUid}-f5`} name="number_field_5"
                value={harvestedBundles}
                onChange={(e) => setHarvestedBundles(e.target.value)}
                type="number"
                inputMode="numeric"
                min={1}
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f6`} className="block font-semibold mb-1">الفاقد / التالف</label>
              <input id={`${formUid}-f6`} name="number_field_6"
                value={shrinkageBundles}
                onChange={(e) => setShrinkageBundles(e.target.value)}
                type="number"
                inputMode="numeric"
                min={0}
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
              />
            </div>
          </div>
          <div>
            <label htmlFor={`${formUid}-f7`} className="block font-semibold mb-1">ملاحظات الدفعة</label>
            <input id={`${formUid}-f7`} name="text_field_7"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              type="text"
              placeholder="توريد مستودع رئيسي - دفعة جديدة"
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            />
          </div>
          <button type="submit" className="w-full py-2.5 rounded-xl accent-bg font-bold shadow-sm">
            {editingId ? "حفظ تعديلات دفعة المخزون" : "+ تسجيل دفعة المخزون"}
          </button>
        </form>
      </SlideOverDrawer>
      )}

      {(isHarvest || inventoryBatches.length > 0) && (
      <div className="card-surface rounded-2xl p-5 space-y-4 overflow-x-auto">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-extrabold">
              مطابقة دفعات المخزون التجاري (الوارد مقابل المباع والفاقد والمتبقي)
            </h3>
            <p className="text-xs text-slate-500">
              رقابة دقيقة على كميات الأصناف والوحدات لكل دفعة لمنع العجز أو الفاقد غير المبرر
            </p>
            {lastRefreshedAt && (
              <div className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold mt-0.5">
                {formatRefreshTimestamp(lastRefreshedAt)}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 no-print">
            {onRefreshState && (
              <button
                type="button"
                onClick={() => void handleRefreshHarvest()}
                disabled={refreshing}
                className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold inline-flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
                <span>تحديث</span>
              </button>
            )}
            {!readOnly && (
              <>
                <button
                  type="button"
                  data-testid="inventory-sync-catalog-btn"
                  disabled={syncingCatalog}
                  onClick={() => void handleSyncCatalogFromHarvest()}
                  className="px-3 py-1.5 rounded-xl border border-emerald-500 text-emerald-700 dark:text-emerald-300 text-xs font-extrabold inline-flex items-center gap-1.5 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingCatalog ? "animate-spin" : ""}`} />
                  <span>{syncingCatalog ? "جاري النشر..." : "نشر ومزامنة مع قائمة أسعار العملاء"}</span>
                </button>
                {isHarvest && (
                  <button
                    type="button"
                    onClick={openCreateDrawer}
                    className="px-3.5 py-1.5 rounded-xl accent-bg text-xs font-extrabold inline-flex items-center gap-1.5 shadow-sm"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>تسجيل دفعة مخزون</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
          <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 p-3 bg-slate-50/70 dark:bg-slate-900/40">
            <div className="text-[11px] text-slate-500 font-semibold">إجمالي الوارد</div>
            <div className="text-sm font-black tabular-nums mt-0.5">{fmtNum(reconciliation.summary.totalHarvested)} {terms.unitSingular}</div>
          </div>
          <div className="rounded-xl border border-emerald-200 dark:border-emerald-800/60 p-3 bg-emerald-50/50 dark:bg-emerald-950/20">
            <div className="text-[11px] text-emerald-700 dark:text-emerald-300 font-semibold">المباع للعملاء</div>
            <div className="text-sm font-black text-emerald-700 dark:text-emerald-300 tabular-nums mt-0.5">{fmtNum(reconciliation.summary.totalMatchedSold)} {terms.unitSingular}</div>
          </div>
          <div className="rounded-xl border border-amber-200 dark:border-amber-800/60 p-3 bg-amber-50/50 dark:bg-amber-950/20">
            <div className="text-[11px] text-amber-700 dark:text-amber-300 font-semibold">الفاقد / التالف</div>
            <div className="text-sm font-black text-amber-700 dark:text-amber-300 tabular-nums mt-0.5">{fmtNum(reconciliation.summary.totalShrinkage)} {terms.unitSingular}</div>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 p-3 bg-slate-50/70 dark:bg-slate-900/40">
            <div className="text-[11px] text-slate-500 font-semibold">الصافي المتبقي</div>
            <div className={`text-sm font-black tabular-nums mt-0.5 ${reconciliation.summary.totalRemaining < 0 ? "text-rose-600" : ""}`}>
              {fmtNum(reconciliation.summary.totalRemaining)} {terms.unitSingular}
            </div>
          </div>
        </div>

        {reconciliation.unmatchedSalesGroups.length > 0 && (
          <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/30 p-3.5 text-xs space-y-1.5">
            <div className="flex items-center gap-2 font-extrabold text-amber-800 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                تنبيه مطابقة: توجد مبيعات مفتوحة (<bdi dir="ltr">{fmtNum(reconciliation.summary.totalUnmatchedSold)}</bdi> وحدة) بدون دفعة مخزون مسجلة ومطابقة
              </span>
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              {reconciliation.unmatchedSalesGroups.map((ug, idx) => {
                const proj = projects.find((p) => p.id === ug.projectId);
                return (
                  <span
                    key={`${ug.projectId}-${ug.harvest}-${ug.grade}-${idx}`}
                    className="inline-flex flex-wrap items-center gap-1 px-2.5 py-1 rounded-lg bg-white/90 dark:bg-slate-900/70 border border-amber-200 dark:border-amber-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200"
                  >
                    <span>{proj?.name || ug.projectId} — {ug.harvest} ({ug.grade}):</span>
                    <strong className="text-amber-700 dark:text-amber-300 tabular-nums">
                      {fmtNum(ug.soldBundles)} {terms.unitSingular} ({ug.saleCount} فواتير)
                    </strong>
                  </span>
                );
              })}
            </div>
          </div>
        )}

        {inventoryBatches.length === 0 ? (
          <EmptyState
            title="لا توجد دفعات مخزون مسجلة حالياً"
            description="أضف دفعة مخزون جديدة لبدء مطابقة الوارد مع المبيعات والفاقد لكل دفعة وصنف."
            actionLabel={isHarvest && !readOnly ? "تسجيل دفعة مخزون الآن" : undefined}
            onAction={isHarvest && !readOnly ? openCreateDrawer : undefined}
          />
        ) : (
          <>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-xs text-start border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-700 bg-slate-100/90 dark:bg-slate-800/90">
                    <th className="p-2.5">{terms.projectCycleCol}</th>
                    <th className="p-2.5">{terms.gradeLabel}</th>
                    <th className="p-2.5">الوارد (إجمالي)</th>
                    <th className="p-2.5">المباع للعملاء</th>
                    <th className="p-2.5">الفاقد / التالف</th>
                    <th className="p-2.5">المتبقي بالمخزون</th>
                    <th className="p-2.5 min-w-[155px]">حالة المطابقة</th>
                    {!readOnly && canEditRecords && onEditInventoryBatch && (
                      <th className="p-2.5 no-print">إجراء</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                  {reconciliation.rows.map((row) => {
                    const b = row.batch;
                    const proj = projects.find((p) => p.id === "");
                    return (
                      <tr key={b.id}>
                        <td className="p-2.5 font-bold align-middle">
                          <div>{proj ? proj.name : ""} — {b.harvest}</div>
                          {Boolean(false) && (() => {
                            const sp = proj?.subProjects?.find((x) => x.id === "");
                            return sp ? (
                              <span className="inline-block mt-0.5 text-[10px] font-mono px-1.5 py-0.2 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                                {sp.code ? `${sp.code} • ${sp.nameAr}` : sp.nameAr}
                              </span>
                            ) : null;
                          })()}
                        </td>
                        <td className="p-2.5 align-middle">
                          <span className="accent-badge inline-flex flex-wrap max-w-full px-2 py-0.5 rounded font-semibold whitespace-normal break-words">
                            {b.grade}
                          </span>
                        </td>
                        <td className="p-2.5 font-extrabold tabular-nums align-middle">{fmtNum(row.harvestedBundles)} {terms.unitSingular}</td>
                        <td className="p-2.5 text-emerald-600 font-bold tabular-nums align-middle">
                          {fmtNum(row.soldBundles)} {terms.unitSingular}
                        </td>
                        <td className="p-2.5 text-amber-600 font-semibold tabular-nums align-middle">
                          {fmtNum(row.shrinkageBundles)} {terms.unitSingular}
                        </td>
                        <td className="p-2.5 font-extrabold tabular-nums align-middle">{fmtNum(row.remainingBundles)} {terms.unitSingular}</td>
                        <td className="p-2.5 align-middle min-w-[155px]">
                          {renderReconciliationBadge(row.status, row.remainingBundles, row.shortageBundles)}
                        </td>
                        {!readOnly && canEditRecords && onEditInventoryBatch && (
                          <td className="p-2.5 no-print align-middle">
                            <button
                              type="button"
                              onClick={() => openEditDrawer(b)}
                              className="inline-flex items-center gap-1 text-indigo-600 hover:underline font-bold"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>تعديل</span>
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile RTL Cards — avoids horizontal clipping of status badges */}
            <div className="md:hidden space-y-3">
              {reconciliation.rows.map((row) => {
                const b = row.batch;
                const proj = projects.find((p) => p.id === "");
                return (
                  <div
                    key={b.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-2.5 bg-slate-50/40 dark:bg-slate-900/30"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-extrabold text-xs text-slate-900 dark:text-slate-100 break-words">
                          {proj ? proj.name : ""} — {b.harvest}
                        </div>
                        <span className="accent-badge inline-flex mt-1 px-2 py-0.5 rounded text-[11px] font-semibold">
                          {b.grade}
                        </span>
                      </div>
                      {!readOnly && canEditRecords && onEditInventoryBatch && (
                        <button
                          type="button"
                          onClick={() => openEditDrawer(b)}
                          className="shrink-0 inline-flex items-center gap-1 text-indigo-600 font-bold text-xs px-2 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/40"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>تعديل</span>
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-[11px] border-y border-slate-200/80 dark:border-slate-700/80 py-2">
                      <div>
                        <span className="text-slate-500">{terms.inboundColShort}: </span>
                        <strong className="tabular-nums">{fmtNum(row.harvestedBundles)}</strong>
                      </div>
                      <div>
                        <span className="text-emerald-600">المباع: </span>
                        <strong className="text-emerald-600 tabular-nums">{fmtNum(row.soldBundles)}</strong>
                      </div>
                      <div>
                        <span className="text-amber-600">الفاقد: </span>
                        <strong className="text-amber-600 tabular-nums">{fmtNum(row.shrinkageBundles)}</strong>
                      </div>
                      <div>
                        <span className="text-slate-500">المتبقي: </span>
                        <strong className="tabular-nums">{fmtNum(row.remainingBundles)}</strong>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span className="text-[11px] font-bold text-slate-500 shrink-0">حالة المطابقة:</span>
                      {renderReconciliationBadge(row.status, row.remainingBundles, row.shortageBundles)}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
      )}
        </>
      )}
    </section>
  );
}

