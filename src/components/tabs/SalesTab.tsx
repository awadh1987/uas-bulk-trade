"use client";

import React, { useId, useEffect, useMemo, useRef, useState } from "react";
import {
  clearIntentIdempotencyKey,
  getIntentIdempotencyKey,
} from "@/lib/idempotencyClient";
import { useConfirmAction } from "@/components/ui/useConfirmAction";
import {
  CheckCircle2,
  DollarSign,
  Download,
  Package,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  TrendingUp,
  Users,
  Wallet,
} from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { ConfirmActionModal } from "@/components/ui/ConfirmActionModal";
import { SlideOverDrawer } from "@/components/SlideOverDrawer";
import { QuickMasterCreateModal } from "@/components/QuickMasterCreateModal";
import { CostCenterSelector } from "@/components/CostCenterSelector";
import { SaveDraftButton } from "@/components/SaveDraftButton";
import { SelectWithOther } from "@/components/SelectWithOther";
import { ActionOverflowMenu } from "@/components/ActionOverflowMenu";
import {
  BulkRowCheckbox,
  BulkSelectMasterBar,
  BulkTableHeaderCheckbox,
  StickyBulkActionBar,
  useBulkSelection,
} from "@/components/BulkSelectionActionBar";
import { DirectSalesInvoiceComposer } from "@/components/sales/DirectSalesInvoiceComposer";
import { WalkInGateQueuePanel } from "@/components/sales/WalkInGateQueuePanel";
import { UasDateInput } from "@/components/UasDateInput";
import { PhoneContactInput } from "@/components/PhoneContactInput";
import {
  AccountingDirectionSelector,
  type CustomAccountPayload,
  type AccountingDirectionValue,
} from "@/components/AccountingDirectionSelector";
import { computeSaleTotals, fmtNum } from "@/lib/formulas";
import { useActiveWarehouseScope } from "@/hooks/useActiveWarehouseScope";
import { evaluateSaleAgainstHarvestStock } from "@/lib/harvestReconciliation";
import { getSectorTerms, type TradingSectorMode } from "@/lib/sectorTerminology";
import { formatIsoToDmy, formatRefreshTimestamp } from "@/lib/uiFormatters";
import { filterOutSyntheticTestRecords, isSyntheticTestRecord } from "@/lib/testRecordHygiene";
import {
  printUasDocument,
  resolveLetterheadFromProfile,
} from "@/lib/print/uasDocumentPrinter";
import type {
  UasEnterpriseProfile,
  UasInventoryBatch,
  UasProject,
  UasSaleTransaction,
  UasTreasuryAccount,
  UasUser,
} from "@/types/uas";

interface QuickCustomerOption {
  id: string;
  code: string;
  nameAr: string;
  phone: string;
  creditLimit?: number;
  pricingTier?: string;
  totalReceivable?: number;
  overdueBalance?: number;
  overdueInvoiceCount?: number;
}

export type SalePayload = {
  projectId?: string;
  subProjectId?: string | null;
  harvest: string;
  batch: string;
  dailyBatchLabel?: string;
  sequenceNumber?: string;
  salesOfficerId?: string;
  salesOfficerTitle?: string;
  revenueAccountCode?: string;
  treasuryAccountId?: string;
  customAccount?: CustomAccountPayload;
  grade: string;
  customer: string;
  phone: string;
  bundles: number;
  price: number;
  credit: number;
  date: string;
  voucherNo: string;
  notes: string;
  costCenterId?: string | null;
  allowNegativeStock?: boolean;
  itemId?: string | null;
  unitId?: string | null;
  warehouseId?: string | null;
};

interface UnifiedCatalogPickerItem {
  id: string;
  sku: string;
  barcode?: string | null;
  nameAr: string;
  wholesalePrice: number;
  retailPrice: number;
  availableBaseQty?: number;
  baseUnitId?: string;
  defaultWarehouseId?: string | null;
  baseUnit?: { nameAr?: string } | null;
  conversions?: Array<{
    unitId: string;
    unitName?: string | null;
    factorToBase?: number | string;
    sellPrice?: number | string | null;
    bulkUnitPrice?: number | string | null;
  }>;
}

interface SalesTabProps {
  projects: UasProject[];
  sales: UasSaleTransaction[];
  inventoryBatches?: UasInventoryBatch[];
  treasuryAccounts?: UasTreasuryAccount[];
  currentUser?: UasUser;
  enterpriseProfile?: UasEnterpriseProfile | null;
  sector?: TradingSectorMode;
  readOnly?: boolean;
  canEditRecords?: boolean;
  canEditDate?: boolean;
  onAddSale: (payload: SalePayload) => Promise<boolean>;
  onEditSale?: (id: string, payload: SalePayload) => Promise<boolean>;
  onDeleteSale: (id: string) => Promise<void>;
  onOpenSaleVoucher: (s: UasSaleTransaction) => void;
  onOpenClientPortalAdmin?: () => void;
  onRefreshState?: () => Promise<void>;
  onToast: (msg: string) => void;
}

const COMMERCIAL_PRESET_GRADES = [
  "صنف جملة ممتاز",
  "درجة أولى",
  "درجة ثانية",
  "عبوات تجزئة",
  "مواد غذائية",
  "بضائع عامة",
  "أخرى (تحديد مخصص)",
];

export function SalesTab({
  projects,
  sales,
  inventoryBatches = [],
  treasuryAccounts = [],
  currentUser,
  enterpriseProfile,
  sector = "COMMERCIAL",
  readOnly = false,
  canEditRecords = false,
  canEditDate = false,
  onAddSale,
  onEditSale,
  onDeleteSale,
  onOpenSaleVoucher,
  onOpenClientPortalAdmin,
  onRefreshState,
  onToast,
}: SalesTabProps) {
  const formUid = useId();
  const intentKeysRef = useRef(new Map<string, string>());
  const { confirmAction, confirmDialog } = useConfirmAction("rtl");
  const terms = getSectorTerms(sector, "ar");
  const isHarvestMode = sector === "HARVEST";
  const presetGrades = COMMERCIAL_PRESET_GRADES;
  const selectableGrades = presetGrades.filter((g) => g !== "أخرى (تحديد مخصص)");
  const [projectId, setProjectId] = useState(projects[0]?.id || "");
  const activeProj = projects.find((p) => p.id === projectId);
  const [harvest, setHarvest] = useState(activeProj?.harvests[0] || "مبيعات تجارية مباشرة");
  const [subProjectId, setSubProjectId] = useState<string>("");

  const [catalogItems, setCatalogItems] = useState<UnifiedCatalogPickerItem[]>([]);
  const [warehouseScope] = useActiveWarehouseScope();
  const [catalogSearch, setCatalogSearch] = useState("");
  const [selectedCatalogItemId, setSelectedCatalogItemId] = useState("");
  const [saleTierMode, setSaleTierMode] = useState<"BULK" | "PARTIAL">("BULK");

  // Concurrent Multi-Officer Sales Fields
  const [sequenceNumber, setSequenceNumber] = useState("");
  const [dailyBatchLabel, setDailyBatchLabel] = useState("");
  const [batch, setBatch] = useState("");
  const [salesOfficerId, setSalesOfficerId] = useState(currentUser?.id || "");
  const [salesOfficerTitle, setSalesOfficerTitle] = useState(
    currentUser?.name
      ? `${currentUser.name} (${currentUser.role || "مسؤول"})`
      : "مسؤول المبيعات"
  );
  const [revenueAccountCode, setRevenueAccountCode] = useState("411101");
  const [customRevenueAccount, setCustomRevenueAccount] = useState<CustomAccountPayload | undefined>();
  const [treasuryAccountId, setTreasuryAccountId] = useState(treasuryAccounts[0]?.id || "t1");

  // Dynamic Grade
  const [selectedGradePreset, setSelectedGradePreset] = useState("صنف جملة ممتاز");
  const [customGradeText, setCustomGradeText] = useState("");

  const [customer, setCustomer] = useState("");
  const [phone, setPhone] = useState("");
  const [bundles, setBundles] = useState("");
  const [price, setPrice] = useState("");
  const [credit, setCredit] = useState("");
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [voucherNo, setVoucherNo] = useState("");
  const [notes, setNotes] = useState("");
  const [allowNegativeStock, setAllowNegativeStock] = useState(false);

  const canOverrideStock =
    currentUser?.role === "SUPER_ADMIN" || currentUser?.role === "CHIEF_ACCOUNTANT";

  const activeGradeForCheck =
    selectedGradePreset === "أخرى (تحديد مخصص)"
      ? customGradeText.trim() || "درجة مخصصة"
      : selectedGradePreset;

  const [costCenterId, setCostCenterId] = useState("");
  const [salesSubView, setSalesSubView] = useState<"sales" | "composer" | "gate_queue">("sales");
  const [pendingDraftIdsForComposer, setPendingDraftIdsForComposer] = useState<string[]>([]);

  // Filters
  const [filterProject, setFilterProject] = useState("ALL");
  const [filterSubProject, setFilterSubProject] = useState("ALL");
  const [filterOfficer, setFilterOfficer] = useState("ALL");
  const [filterDate, setFilterDate] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [hideTestRecords, setHideTestRecords] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState("");
  const [bulkSalesBusy, setBulkSalesBusy] = useState(false);
  const [confirmBulkDeleteOpen, setConfirmBulkDeleteOpen] = useState(false);

  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onQuick = (ev: Event) => {
      if ((ev as CustomEvent<string>).detail === "new-sale" && !readOnly) {
        setDrawerOpen(true);
        window.setTimeout(() => {
          document.getElementById("saleCustomerInput")?.focus();
        }, 120);
      }
    };
    window.addEventListener("uas:quick-action", onQuick);
    return () => window.removeEventListener("uas:quick-action", onQuick);
  }, [readOnly]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [clientOptions, setClientOptions] = useState<QuickCustomerOption[]>([]);
  const [quickClientOpen, setQuickClientOpen] = useState(false);
  const [portalDraftOrders, setPortalDraftOrders] = useState<
    Array<{
      id: string;
      draftNumber: string;
      titleAr: string;
      status: string;
      totalAmount: number;
      payload: {
        portalRequestId?: string;
        requestNumber?: string;
        customerId?: string;
        customer?: string;
        customerAccountCode?: string;
        phone?: string;
        projectId?: string;
        subProjectId?: string | null;
        harvest?: string;
        pickupLocation?: string;
        grade?: string;
        bundles?: number;
        price?: number;
        amount?: number;
        credit?: number;
        debitReceivable?: number;
        treasuryAccountId?: string | null;
        date?: string;
        notes?: string;
        lines?: Array<{
          itemTitle: string;
          qty: number;
          unitLabel: string;
          unitPrice: number;
          lineTotal: number;
        }>;
      };
    }>
  >([]);
  const [handingOverDraftId, setHandingOverDraftId] = useState<string | null>(null);

  const liveStockCheck = useMemo(() => {
    const pid = activeProj?.id || projectId;
    const harv =
      activeProj?.harvests.includes(harvest) ? harvest : activeProj?.harvests[0] || terms.defaultCycleName;
    return evaluateSaleAgainstHarvestStock({
      batches: inventoryBatches,
      sales,
      projectId: pid,
      subProjectId: subProjectId || undefined,
      harvest: harv,
      grade: activeGradeForCheck,
      requestedBundles: Number(bundles) || 0,
      excludeSaleId: editingId || undefined,
    });
  }, [
    inventoryBatches,
    sales,
    activeProj,
    projectId,
    subProjectId,
    harvest,
    terms.defaultCycleName,
    activeGradeForCheck,
    bundles,
    editingId,
  ]);

  useEffect(() => {
    let active = true;
    fetch("/api/sales/customers", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { customers?: QuickCustomerOption[] } | null) => {
        if (active && data?.customers) setClientOptions(data.customers);
      })
      .catch(() => null);

    fetch("/api/drafts?module=SALES&status=ACTIVE_DRAFT", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { drafts?: typeof portalDraftOrders } | null) => {
        if (active && Array.isArray(data?.drafts)) {
          setPortalDraftOrders(data.drafts.filter((d) => Boolean(d.payload?.portalRequestId)));
        }
      })
      .catch(() => null);

    const whQs = warehouseScope !== "ALL" ? `&warehouseId=${encodeURIComponent(warehouseScope)}` : "";
    fetch(`/api/inventory/items?sectorType=COMMERCIAL${whQs}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { items?: UnifiedCatalogPickerItem[] } | null) => {
        if (active && Array.isArray(data?.items)) setCatalogItems(data.items);
      })
      .catch(() => null);

    return () => {
      active = false;
    };
  }, [sales, warehouseScope]);

  const filteredCatalogPickerItems = useMemo(() => {
    const scoped =
      warehouseScope === "ALL"
        ? catalogItems
        : catalogItems.filter((it) => !it.defaultWarehouseId || it.defaultWarehouseId === warehouseScope);
    const q = catalogSearch.trim().toLowerCase();
    if (!q) return scoped.slice(0, 120);
    return scoped
      .filter(
        (it) =>
          it.nameAr.toLowerCase().includes(q) ||
          it.sku.toLowerCase().includes(q) ||
          (it.barcode || "").toLowerCase().includes(q)
      )
      .slice(0, 120);
  }, [catalogItems, catalogSearch, warehouseScope]);

  const selectedCatalogItem = useMemo(
    () => catalogItems.find((it) => it.id === selectedCatalogItemId) || null,
    [catalogItems, selectedCatalogItemId]
  );

  function applyCatalogPickerItem(itemId: string, tier: "BULK" | "PARTIAL") {
    setSelectedCatalogItemId(itemId);
    const it = catalogItems.find((x) => x.id === itemId);
    if (!it) return;
    setSelectedGradePreset("أخرى (تحديد مخصص)");
    setCustomGradeText(`${it.nameAr} (${it.sku})`);
    if (!harvest.trim() || harvest === terms.defaultCycleName) {
      setHarvest(it.nameAr);
    }
    const bulkConv = it.conversions?.find((c) => Number(c.factorToBase || 1) > 1);
    const bulkP = Number(bulkConv?.bulkUnitPrice ?? bulkConv?.sellPrice ?? it.wholesalePrice ?? it.retailPrice ?? 0);
    const partialP = Number(it.retailPrice || it.wholesalePrice || 0);
    const pickedPrice = tier === "PARTIAL" ? partialP : bulkP > 0 ? bulkP : partialP;
    if (pickedPrice > 0) setPrice(String(pickedPrice));
    if (!bundles) setBundles("1");
  }

  const preview = computeSaleTotals(Number(bundles), Number(price), Number(credit));
  const matchedCustomerOption = useMemo(() => {
    const cleanCust = customer.trim().toLowerCase();
    const cleanPhone = phone.trim();
    return (
      clientOptions.find(
        (c) =>
          (cleanCust && c.nameAr.trim().toLowerCase() === cleanCust) ||
          (cleanPhone && c.phone.trim() === cleanPhone)
      ) || null
    );
  }, [clientOptions, customer, phone]);
  const projectedCustomerReceivable =
    (matchedCustomerOption?.totalReceivable || 0) + (preview.debitReceivable || 0);
  const creditLimitExceeded = Boolean(
    matchedCustomerOption &&
    (matchedCustomerOption.creditLimit || 0) > 0 &&
    projectedCustomerReceivable > (matchedCustomerOption.creditLimit || 0) + 0.01
  );
  const hasOverdueBalance = Boolean(
    matchedCustomerOption && (matchedCustomerOption.overdueBalance || 0) > 0.01
  );

  // Available Officers for filtering
  const officerOptions = useMemo(() => {
    const set = new Set<string>();
    sales.forEach((s) => {
      if (s.salesOfficerTitle) set.add(s.salesOfficerTitle);
    });
    return Array.from(set);
  }, [sales]);

  function openCreateDrawer() {
    setEditingId(null);
    const defProj = projects[0];
    setProjectId(defProj?.id || "");
    setSubProjectId("");
    setHarvest(defProj?.harvests[0] || "");

    const year = new Date().getFullYear();
    const nextSeq = `SO-${year}-${String(sales.length + 1).padStart(4, "0")}`;
    setSequenceNumber(nextSeq);
    setDailyBatchLabel("");
    setBatch(nextSeq);

    const defaultTitle = currentUser?.name
      ? `${currentUser.name} (${currentUser.role || "مسؤول"})`
      : "مسؤول المبيعات";
    setSalesOfficerId(currentUser?.id || "");
    setSalesOfficerTitle(defaultTitle);

    setRevenueAccountCode("411101");
    setCustomRevenueAccount(undefined);
    setTreasuryAccountId(treasuryAccounts[0]?.id || "t1");

    setSelectedGradePreset("صنف جملة ممتاز");
    setCustomGradeText("");
    setSelectedCatalogItemId("");
    setCatalogSearch("");
    setSaleTierMode("BULK");
    setCustomer("");
    setPhone("");
    setBundles("");
    setPrice("");
    setCredit("");
    setDate(new Date().toISOString().slice(0, 10));
    setVoucherNo(`RV-${Math.floor(100 + Math.random() * 900)}`);
    setNotes("");
    setDrawerOpen(true);
  }

  function openEditDrawer(s: UasSaleTransaction) {
    setEditingId(s.id);
    setProjectId(s.projectId || "");
    setSubProjectId(s.subProjectId || "");
    setHarvest(s.harvest);
    setSequenceNumber(s.sequenceNumber || s.batch);
    setDailyBatchLabel(s.dailyBatchLabel || s.batch);
    setBatch(s.batch);
    setSalesOfficerId(s.salesOfficerId || currentUser?.id || "");
    setSalesOfficerTitle(s.salesOfficerTitle || currentUser?.name || "مسؤول المبيعات");
    setRevenueAccountCode(s.revenueAccountCode || "411101");
    setCustomRevenueAccount(undefined);
    setTreasuryAccountId(s.treasuryAccountId || treasuryAccounts[0]?.id || "t1");

    if (presetGrades.includes(s.grade)) {
      setSelectedGradePreset(s.grade);
      setCustomGradeText("");
    } else {
      setSelectedGradePreset("أخرى (تحديد مخصص)");
      setCustomGradeText(s.grade);
    }

    setCustomer(s.customer);
    setPhone(s.phone || "");
    setBundles(String(s.bundles));
    setPrice(String(s.price));
    setCredit(String(s.credit));
    setDate(s.date.slice(0, 10));
    setVoucherNo(s.voucherNo || "");
    setNotes(s.notes || "");
    setDrawerOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!customer.trim()) {
      onToast("يرجى إدخال اسم العميل");
      return;
    }
    const pid = activeProj?.id || projectId || undefined;
    const harv =
      (activeProj?.harvests.includes(harvest) ? harvest : harvest.trim()) ||
      activeProj?.harvests[0] ||
      "مبيعات تجارية مباشرة";

    // Non-blocking Duplicate Entry Warning (same party, project, and amount)
    if (!editingId) {
      const saleTotal = (Number(bundles) || 0) * (Number(price) || 0);
      const isDuplicate = sales.some(
        (s) =>
          (s.projectId || undefined) === pid &&
          s.customer.trim().toLowerCase() === customer.trim().toLowerCase() &&
          Math.abs(Number(s.total) - saleTotal) < 0.01
      );
      if (isDuplicate) {
        const proceed = await confirmAction({
          title: "تنبيه بوجود عملية مبيعات مماثلة",
          description: `تم العثور على عملية سابقة مسجلة لنفس العميل (${customer.trim()}) بنفس المبلغ (${saleTotal.toLocaleString()} ريال).\n\nهل ترغب في المتابعة وتأكيد تسجيل العملية؟`,
          confirmLabel: "متابعة وتسجيل",
          cancelLabel: "إلغاء",
          tone: "warning",
        });
        if (!proceed) return;
      }
    }

    const finalGrade =
      selectedGradePreset === "أخرى (تحديد مخصص)"
        ? customGradeText.trim() || "درجة مخصصة"
        : selectedGradePreset;

    const payload: SalePayload = {
      projectId: pid,
      subProjectId: subProjectId || undefined,
      harvest: harv,
      batch: sequenceNumber.trim() || batch,
      dailyBatchLabel: dailyBatchLabel.trim() || "وردية مفتوحة",
      sequenceNumber: sequenceNumber.trim() || undefined,
      salesOfficerId: salesOfficerId || undefined,
      salesOfficerTitle: salesOfficerTitle.trim() || undefined,
      revenueAccountCode: revenueAccountCode || "411101",
      treasuryAccountId: treasuryAccountId || undefined,
      customAccount: customRevenueAccount,
      grade: finalGrade,
      customer: customer.trim(),
      phone: phone.trim(),
      bundles: Number(bundles) || 0,
      price: Number(price) || 0,
      credit: Number(credit) || 0,
      date: date || new Date().toISOString().slice(0, 10),
      voucherNo: voucherNo.trim() || `RV-${Math.floor(100 + Math.random() * 900)}`,
      notes: notes.trim(),
      costCenterId: costCenterId || undefined,
      allowNegativeStock: allowNegativeStock || undefined,
      ...(selectedCatalogItem
        ? {
          itemId: selectedCatalogItem.id,
          unitId: selectedCatalogItem.baseUnitId || null,
          warehouseId:
            warehouseScope !== "ALL"
              ? warehouseScope
              : selectedCatalogItem.defaultWarehouseId || null,
        }
        : warehouseScope !== "ALL"
          ? { warehouseId: warehouseScope }
          : {}),
    };

    const ok =
      editingId && onEditSale
        ? await onEditSale(editingId, payload)
        : await onAddSale(payload);

    if (ok) {
      setEditingId(null);
      setCustomer("");
      setNotes("");
      setCostCenterId("");
      setAllowNegativeStock(false);
      setDrawerOpen(false);
    }
  }

  // Filtered Sales Logic
  const filteredRawSales = useMemo(() => {
    return sales.filter((s) => {
      if (filterProject !== "ALL" && s.projectId !== filterProject) return false;
      if (filterSubProject !== "ALL" && s.subProjectId !== filterSubProject) return false;
      if (filterOfficer !== "ALL" && s.salesOfficerTitle !== filterOfficer) return false;
      if (filterDate && !s.date.startsWith(filterDate)) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchSeq = (s.sequenceNumber || "").toLowerCase().includes(q);
        const matchCust = s.customer.toLowerCase().includes(q);
        const matchPhone = (s.phone || "").toLowerCase().includes(q);
        const matchBatch = (s.batch || "").toLowerCase().includes(q);
        const matchVoucher = (s.voucherNo || "").toLowerCase().includes(q);
        if (!matchSeq && !matchCust && !matchPhone && !matchBatch && !matchVoucher) return false;
      }
      return true;
    });
  }, [sales, filterProject, filterSubProject, filterOfficer, filterDate, searchQuery]);

  const { visible: visibleSales, hiddenCount: hiddenTestSalesCount } = useMemo(
    () => filterOutSyntheticTestRecords(filteredRawSales, hideTestRecords),
    [filteredRawSales, hideTestRecords]
  );

  const draftBulk = useBulkSelection(
    useMemo(
      () => portalDraftOrders.filter((d) => Boolean(d.payload.portalRequestId)).map((d) => d.id),
      [portalDraftOrders]
    )
  );
  const salesBulk = useBulkSelection(useMemo(() => visibleSales.map((s) => s.id), [visibleSales]));

  const handleBulkDraftHandover = async () => {
    const selectedDrafts = portalDraftOrders.filter(
      (d) => draftBulk.selectedSet.has(d.id) && d.payload.portalRequestId
    );
    const reqIds = selectedDrafts
      .map((d) => d.payload.portalRequestId)
      .filter((x): x is string => Boolean(x));
    if (reqIds.length === 0) return;
    setBulkSalesBusy(true);
    const bulkFp = JSON.stringify({
      a: "BULK_HANDOVER",
      ids: [...reqIds].sort(),
      p: projectId || "",
      t: treasuryAccountId || "",
    });
    const bulkIdempKey = getIntentIdempotencyKey(intentKeysRef.current, bulkFp, "hnd-bulk");
    try {
      const res = await fetch("/api/portal-admin/requests", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": bulkIdempKey,
        },
        body: JSON.stringify({
          action: "BULK_WORKFLOW",
          workflowAction: "HANDOVER",
          requestIds: reqIds,
          projectId: projectId || undefined,
          treasuryId: treasuryAccountId || undefined,
        }),
      });
      const out = (await res.json()) as { message?: string; error?: string; processedCount?: number };
      if (!res.ok) {
        onToast(out.error || "تعذر إتمام التسليم للمحدد");
        return;
      }
      clearIntentIdempotencyKey(intentKeysRef.current, bulkFp);
      const removedIds = new Set(draftBulk.selectedSet);
      onToast(out.message || `✅ تم إتمام التسليم وترحيل ${out.processedCount ?? reqIds.length} طلب`);
      draftBulk.clearSelection();
      setPortalDraftOrders((prev) => prev.filter((d) => !removedIds.has(d.id)));
      await onRefreshState?.();
    } catch {
      onToast("⚠️ خطأ في الاتصال أثناء إتمام التسليم الجماعي");
    } finally {
      setBulkSalesBusy(false);
    }
  };

  const handleBulkExportSalesCsv = () => {
    const selectedRows = visibleSales.filter((s) => salesBulk.selectedSet.has(s.id));
    if (selectedRows.length === 0) return;
    const headers = ["رقم العملية", "التاريخ", "العميل", "الهاتف", "الصنف/الدرجة", "الكمية", "السعر", "الإجمالي", "المقبوض", "المتبقي", "السند"];
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [
      headers.map(esc).join(","),
      ...selectedRows.map((s) =>
        [
          s.sequenceNumber || s.batch,
          s.date.slice(0, 10),
          s.customer,
          s.phone,
          s.grade,
          s.bundles,
          s.price,
          s.total,
          s.credit,
          s.debit,
          s.voucherNo,
        ]
          .map(esc)
          .join(",")
      ),
    ];
    const blob = new Blob([`\uFEFF${lines.join("\n")}`], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sales-selected-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onToast(`✅ تم تصدير ${selectedRows.length} عملية بيع إلى CSV`);
  };

  const handleBulkDeleteSales = () => {
    if (salesBulk.selectedIds.length === 0 || readOnly) return;
    setConfirmBulkDeleteOpen(true);
  };

  const executeBulkDeleteSales = async () => {
    if (salesBulk.selectedIds.length === 0 || readOnly) return;
    setBulkSalesBusy(true);
    try {
      for (const id of salesBulk.selectedIds) {
        await onDeleteSale(id);
      }
      salesBulk.clearSelection();
      await onRefreshState?.();
    } finally {
      setBulkSalesBusy(false);
    }
  };

  const hasActiveFilters =
    filterProject !== "ALL" ||
    filterSubProject !== "ALL" ||
    filterOfficer !== "ALL" ||
    Boolean(filterDate) ||
    Boolean(searchQuery.trim()) ||
    hideTestRecords;

  const resetAllFilters = () => {
    setFilterProject("ALL");
    setFilterSubProject("ALL");
    setFilterOfficer("ALL");
    setFilterDate("");
    setSearchQuery("");
    setHideTestRecords(false);
  };

  const handleRefresh = async () => {
    if (!onRefreshState) return;
    setRefreshing(true);
    try {
      await onRefreshState();
      setLastRefreshedAt(new Date().toISOString());
      onToast("✅ تم تحديث سجل المبيعات والتحصيل من الخادم");
    } catch {
      onToast("تعذر تحديث سجل المبيعات");
    } finally {
      setRefreshing(false);
    }
  };

  // Shift & Daily KPI aggregates
  const sumBundles = visibleSales.reduce((a, b) => a + Number(b.bundles), 0);
  const sumTotal = visibleSales.reduce((a, b) => a + Number(b.total), 0);
  const sumCredit = visibleSales.reduce((a, b) => a + Number(b.credit), 0);
  const sumDebit = visibleSales.reduce((a, b) => a + Number(b.debit), 0);

  const activeShiftOfficers = useMemo(() => {
    const list: string[] = [];
    visibleSales.forEach((s) => {
      const name = s.salesOfficerTitle || "مسؤول المبيعات";
      if (!list.includes(name)) list.push(name);
    });
    return list;
  }, [visibleSales]);

  return (
    <section className="space-y-6">
      {/* Prominent In-Place Client Portal & Sales Switch inside Sales */}
      <div className="card-surface rounded-2xl p-2 flex flex-wrap items-center justify-between gap-2 border border-slate-200 dark:border-slate-800 no-print">
        <div className="flex flex-wrap items-center gap-1.5 text-xs font-extrabold">
          <button
            type="button"
            data-testid="sales-subview-sales"
            onClick={() => setSalesSubView("sales")}
            className={`px-3.5 py-2 rounded-xl transition inline-flex items-center gap-1.5 ${salesSubView === "sales"
              ? "accent-bg shadow-sm"
              : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              }`}
          >
            <TrendingUp className="w-3.5 h-3.5" />
            <span>سجل فواتير المبيعات</span>
          </button>
          {!readOnly && (
            <button
              type="button"
              data-testid="sales-subview-composer"
              onClick={() => setSalesSubView("composer")}
              className={`px-3.5 py-2 rounded-xl transition inline-flex items-center gap-1.5 ${salesSubView === "composer"
                ? "accent-bg shadow-sm"
                : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>فاتورة بيع مباشر (متعدد الأصناف)</span>
            </button>
          )}
          <button
            type="button"
            data-testid="sales-subview-gate-queue"
            onClick={() => setSalesSubView("gate_queue")}
            className={`px-3.5 py-2 rounded-xl transition inline-flex items-center gap-1.5 ${salesSubView === "gate_queue"
              ? "accent-bg shadow-sm"
              : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>بوابة العملاء الحضورية (Gate Queue)</span>
          </button>
        </div>
        {onOpenClientPortalAdmin && (
          <button
            type="button"
            data-testid="sales-goto-portal-hub"
            onClick={onOpenClientPortalAdmin}
            className="px-3.5 py-2 rounded-xl border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 text-xs font-extrabold inline-flex items-center gap-1.5 hover:bg-emerald-100 dark:hover:bg-emerald-950/60 transition"
          >
            <Users className="w-3.5 h-3.5" />
            <span>بوابة الطلبات والمحادثات ←</span>
          </button>
        )}
      </div>

      {salesSubView === "composer" ? (
        <DirectSalesInvoiceComposer
          treasuryAccounts={treasuryAccounts}
          currentUser={currentUser}
          enterpriseProfile={enterpriseProfile}
          readOnly={readOnly}
          canEditDate={canEditDate}
          initialDraftIdsToOpen={pendingDraftIdsForComposer}
          onConsumedInitialDraft={() => setPendingDraftIdsForComposer([])}
          onRefreshState={onRefreshState}
          onToast={onToast}
        />
      ) : salesSubView === "gate_queue" ? (
        <WalkInGateQueuePanel
          treasuryAccounts={treasuryAccounts}
          currentUser={currentUser}
          enterpriseProfile={enterpriseProfile}
          readOnly={readOnly}
          onOpenDraftInComposer={(draftId) => {
            setPendingDraftIdsForComposer([draftId]);
            setSalesSubView("composer");
          }}
          onOpenDraftsInComposer={(draftIds) => {
            setPendingDraftIdsForComposer(draftIds);
            setSalesSubView("composer");
          }}
          onRefreshState={onRefreshState}
          onToast={onToast}
        />
      ) : (
        <>
          {/* 1. Daily Sales Multi-Officer KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {/* KPI 1: Total Sales Volume */}
            <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
              <div>
                <div className="text-[11px] font-bold text-slate-500 flex items-center gap-1.5">
                  <Package className="w-3.5 h-3.5 text-sky-600" />
                  <span>إجمالي حجم المبيعات</span>
                </div>
                <div className="text-xl font-black text-slate-900 dark:text-slate-100 mt-1 tabular-nums">
                  {fmtNum(sumTotal)} <span className="text-xs font-normal text-slate-500">ريال</span>
                </div>
                <div className="text-[11px] font-semibold text-sky-600 mt-0.5">
                  {fmtNum(sumBundles)} وحدة قياس مباعة ({visibleSales.length} عملية)
                </div>
              </div>
              <div className="w-10 h-10 rounded-xl bg-sky-50 dark:bg-sky-950/40 text-sky-600 flex items-center justify-center font-bold">
                <TrendingUp className="w-5 h-5" />
              </div>
            </div>

            {/* KPI 2: Cash Collections */}
            <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
              <div>
                <div className="text-[11px] font-bold text-slate-500 flex items-center gap-1.5">
                  <Wallet className="w-3.5 h-3.5 text-emerald-600" />
                  <span>المقبوضات النقدية</span>
                </div>
                <div className="text-xl font-black text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums">
                  {fmtNum(sumCredit)} <span className="text-xs font-normal text-slate-500">ريال</span>
                </div>
                <div className="text-[11px] font-semibold text-slate-400 mt-0.5">
                  توريد فوري إلى الخزائن والبنوك
                </div>
              </div>
              <div className="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 flex items-center justify-center font-bold">
                <DollarSign className="w-5 h-5" />
              </div>
            </div>

            {/* KPI 3: Receivables / Credit Due */}
            <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
              <div>
                <div className="text-[11px] font-bold text-slate-500 flex items-center gap-1.5">
                  <DollarSign className="w-3.5 h-3.5 text-rose-600" />
                  <span>ديون العملاء الآجلة</span>
                </div>
                <div className="text-xl font-black text-rose-600 dark:text-rose-400 mt-1 tabular-nums">
                  {fmtNum(sumDebit)} <span className="text-xs font-normal text-slate-500">ريال</span>
                </div>
                <div className="text-[11px] font-semibold text-rose-500 mt-0.5">
                  ذمم مدينة مرحلة إلى حسابات العملاء
                </div>
              </div>
              <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 flex items-center justify-center font-bold">
                <ShieldCheck className="w-5 h-5" />
              </div>
            </div>

            {/* KPI 4: Active Shift Officers */}
            <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
              <div className="min-w-0 pr-1">
                <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-indigo-600" />
                  <span>مسؤولو المبيعات النشطون بالوردية</span>
                </div>
                <div className="text-xl font-black text-indigo-600 dark:text-indigo-400 mt-1 tabular-nums">
                  {activeShiftOfficers.length}{" "}
                  <span className="text-xs font-normal text-slate-500">مسؤولين</span>
                </div>
                <div className="text-[11px] text-slate-500 truncate mt-0.5">
                  {activeShiftOfficers.slice(0, 2).join("، ") || "لا توجد عمليات"}
                  {activeShiftOfficers.length > 2 ? ` (+${activeShiftOfficers.length - 2})` : ""}
                </div>
              </div>
              <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 flex items-center justify-center font-bold shrink-0">
                <Users className="w-5 h-5" />
              </div>
            </div>
          </div>

          {/* Linked Approved Client Portal Orders Ready for Sales Cycle Completion */}
          {portalDraftOrders.length > 0 && !readOnly && (
            <div className="card-surface rounded-2xl p-4 border border-emerald-200 dark:border-emerald-900 bg-emerald-50/40 dark:bg-emerald-950/20 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-black text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  <span>أوامر بيع بوابة العملاء المعتمدة ({portalDraftOrders.length})</span>
                </div>
                <span className="text-[11px] text-slate-500">
                  جاهزة للتحميل في نموذج المبيعات أو إتمام التسليم والترحيل المباشر
                </span>
              </div>
              <BulkSelectMasterBar
                visibleCount={draftBulk.visibleCount}
                selectedCount={draftBulk.selectedCount}
                allVisibleSelected={draftBulk.allVisibleSelected}
                someVisibleSelected={draftBulk.someVisibleSelected}
                onToggleAllVisible={draftBulk.toggleAllVisible}
                onClearSelection={draftBulk.clearSelection}
                itemLabelPlural="أمر"
                testIdPrefix="sales-portal-drafts"
                extraRight={
                  draftBulk.selectedCount > 0 ? (
                    <button
                      type="button"
                      disabled={bulkSalesBusy}
                      onClick={() => void handleBulkDraftHandover()}
                      className="px-3 py-1 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>إتمام التسليم والفوترة للمحدد ({draftBulk.selectedCount})</span>
                    </button>
                  ) : null
                }
              />
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {portalDraftOrders.map((d) => (
                  <div
                    key={d.id}
                    className={`p-3 rounded-xl border bg-white dark:bg-slate-900 space-y-2 transition ${draftBulk.isSelected(d.id)
                      ? "border-emerald-500 ring-1 ring-emerald-500/30"
                      : "border-slate-200 dark:border-slate-700"
                      }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {d.payload.portalRequestId && (
                          <BulkRowCheckbox
                            rowId={d.id}
                            label={d.payload.requestNumber || d.draftNumber}
                            checked={draftBulk.isSelected(d.id)}
                            onToggle={draftBulk.toggleOne}
                            uidPrefix={`${formUid}-draft`}
                          />
                        )}
                        <span className="font-mono font-black px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                          <bdi dir="ltr">{d.payload.requestNumber || d.draftNumber}</bdi>
                        </span>
                        <span className="font-black">{d.payload.customer || d.titleAr}</span>
                        {d.payload.customerAccountCode && (
                          <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-200">
                            COA {d.payload.customerAccountCode}
                          </span>
                        )}
                      </div>
                      <span className="font-mono font-black text-emerald-700 dark:text-emerald-300">
                        {fmtNum(d.totalAmount)} ريال
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 flex flex-wrap gap-3">
                      <span>استلام من: <strong>{d.payload.pickupLocation || "السوق"}</strong></span>
                      <span>دائن (مقبوض): <strong className="text-emerald-600">{fmtNum(d.payload.credit || 0)} ريال</strong></span>
                      <span>مدين (متبقي): <strong className="text-rose-600">{fmtNum(d.payload.debitReceivable || 0)} ريال</strong></span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          if (d.payload.projectId) setProjectId(d.payload.projectId);
                          setCustomer(d.payload.customer || "");
                          setPhone(d.payload.phone || "");
                          if (d.payload.grade) {
                            setSelectedGradePreset("أخرى (تحديد مخصص)");
                            setCustomGradeText(d.payload.grade);
                          }
                          setBundles(String(d.payload.bundles || 1));
                          setPrice(String(d.payload.price || 0));
                          setCredit(String(d.payload.credit || 0));
                          setNotes(d.payload.notes || "");
                          setEditingId(null);
                          setDrawerOpen(true);
                        }}
                        className="px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        تحميل في نموذج البيع
                      </button>
                      {d.payload.portalRequestId && (
                        <button
                          type="button"
                          disabled={handingOverDraftId === d.id}
                          onClick={async () => {
                            const hndFp = JSON.stringify({
                              a: "HANDOVER",
                              id: d.payload.portalRequestId,
                              p: (d.payload.projectId || projectId) || "",
                              t: d.payload.treasuryAccountId || treasuryAccountId || "",
                              paid: Number(d.payload.credit || 0),
                            });
                            const hndKey = getIntentIdempotencyKey(intentKeysRef.current, hndFp, "hnd");
                            setHandingOverDraftId(d.id);
                            try {
                              const res = await fetch("/api/portal-admin/requests", {
                                method: "POST",
                                headers: {
                                  "Content-Type": "application/json",
                                  "X-Idempotency-Key": hndKey,
                                },
                                body: JSON.stringify({
                                  requestId: d.payload.portalRequestId,
                                  action: "HANDOVER",
                                  projectId: (d.payload.projectId || projectId) || undefined,
                                  treasuryId: d.payload.treasuryAccountId || treasuryAccountId,
                                  immediatePaidAmount: Number(d.payload.credit || 0),
                                }),
                              });
                              const out = (await res.json()) as { message?: string; error?: string };
                              if (!res.ok) {
                                onToast(out.error || "تعذر إتمام التسليم");
                                return;
                              }
                              clearIntentIdempotencyKey(intentKeysRef.current, hndFp);
                              onToast(out.message || "✅ تم إتمام التسليم وترحيل عملية البيع");
                              setPortalDraftOrders((prev) => prev.filter((x) => x.id !== d.id));
                              await onRefreshState?.();
                            } catch {
                              onToast("⚠️ خطأ في الاتصال أثناء إتمام التسليم");
                            } finally {
                              setHandingOverDraftId(null);
                            }
                          }}
                          className="px-3 py-1 rounded-lg accent-bg font-extrabold disabled:opacity-50"
                        >
                          {handingOverDraftId === d.id ? "جاري الترحيل..." : "إتمام التسليم (تم الاستلام + فاتورة)"}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* SlideOver Drawer for Add / Edit Concurrent Sale */}
          <SlideOverDrawer
            open={drawerOpen && !readOnly}
            onClose={() => {
              setEditingId(null);
              setDrawerOpen(false);
            }}
            title={
              editingId
                ? `تعديل عملية البيع (${sequenceNumber || batch})`
                : "تسجيل عملية بيع فورية متعددة المسؤولين (Concurrent Sale)"
            }
            subtitle="دعم العمليات المفتوحة، الترقيم التسلسلي الآلي، واختيار الحساب الإيرادي والخزينة"
          >
            <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
              {/* Multi-Officer Shift & Sequence Banner */}
              <div className="p-3 rounded-xl bg-sky-50/80 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/60 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-extrabold text-sky-900 dark:text-sky-200 flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-sky-600" />
                    <span>بيانات الوردية ومسؤول التحصيل</span>
                  </span>
                  <span className="font-mono text-[11px] bg-white dark:bg-slate-900 text-sky-700 dark:text-sky-300 px-2 py-0.5 rounded-lg border border-sky-300 dark:border-sky-700 font-bold">
                    {sequenceNumber || "SO-AUTO"}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor={`${formUid}-f1`} className="block font-semibold mb-1">اسم/صفة مسؤول البيع</label>
                    <input id={`${formUid}-f1`} name="text_field_1"
                      type="text"
                      value={salesOfficerTitle}
                      onChange={(e) => setSalesOfficerTitle(e.target.value)}
                      placeholder="مثال: أحمد عوض (مسؤول مبيعات)"
                      className="w-full rounded-xl border border-slate-300 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                    />
                  </div>
                  <div>
                    <label htmlFor={`${formUid}-f2`} className="block font-semibold mb-1">مسمى الوردية / نقطة البيع</label>
                    <input id={`${formUid}-f2`} name="text_field_2"
                      type="text"
                      value={dailyBatchLabel}
                      onChange={(e) => {
                        setDailyBatchLabel(e.target.value);
                        if (!sequenceNumber) setBatch(e.target.value);
                      }}
                      placeholder="مثال: وردية الصباح - نقطة بيع 1"
                      className="w-full rounded-xl border border-slate-300 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                    />
                  </div>
                </div>
              </div>

              {/* Commercial-first: legacy project/sub-project selectors removed from UI while preserving backward-compatible payload parsing */}

              {/* Unified Catalogue Item Picker */}
              <div className="rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/40 dark:bg-emerald-950/20 p-2.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-black text-emerald-900 dark:text-emerald-200">
                    اختيار صنف من الكتالوج الموحد (تعبئة تلقائية للسعر والمخزون)
                  </span>
                  <div className="inline-flex rounded-lg border border-emerald-300 overflow-hidden text-[11px] font-bold">
                    <button
                      type="button"
                      onClick={() => {
                        setSaleTierMode("BULK");
                        if (selectedCatalogItemId) applyCatalogPickerItem(selectedCatalogItemId, "BULK");
                      }}
                      className={`px-2 py-0.5 ${saleTierMode === "BULK" ? "bg-emerald-600 text-white" : "bg-white dark:bg-slate-900"}`}
                    >
                      سعر الجملة
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSaleTierMode("PARTIAL");
                        if (selectedCatalogItemId) applyCatalogPickerItem(selectedCatalogItemId, "PARTIAL");
                      }}
                      className={`px-2 py-0.5 ${saleTierMode === "PARTIAL" ? "bg-emerald-600 text-white" : "bg-white dark:bg-slate-900"}`}
                    >
                      سعر التجزئة
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input name="fld_salestab_1" aria-label="بحث بالاسم أو SKU أو الباركود..."
                    id={`${formUid}-cat-search`}
                    type="text"
                    value={catalogSearch}
                    onChange={(e) => setCatalogSearch(e.target.value)}
                    placeholder="بحث بالاسم أو SKU أو الباركود..."
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                  />
                  <select name="fld_salestab_2"
                    id={`${formUid}-cat-select`}
                    aria-label="اختيار صنف من الكتالوج الموحد"
                    value={selectedCatalogItemId}
                    onChange={(e) => applyCatalogPickerItem(e.target.value, saleTierMode)}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                  >
                    <option value="">-- اختر صنفاً من الكتالوج الموحد --</option>
                    {filteredCatalogPickerItems.map((it) => (
                      <option key={it.id} value={it.id}>
                        {it.nameAr} ({it.sku}) — متاح: {fmtNum(it.availableBaseQty ?? 0)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Cycle & Dynamic Grade / Item */}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor={`${formUid}-f5`} className="block font-semibold mb-1">{terms.cycleLabel}</label>
                  <SelectWithOther id={`${formUid}-f5`} name="selectwithother_field_5"
                    value={harvest}
                    onChange={setHarvest}
                    options={activeProj?.harvests || []}
                    otherOptionLabel={terms.customCycleOption}
                    customPlaceholder={terms.customCyclePlaceholder}
                    className="w-full rounded-xl border border-slate-300 bg-transparent px-2.5 py-2"
                  />
                </div>
                <div>
                  <label htmlFor={`${formUid}-f6`} className="block font-semibold mb-1">{terms.gradeLabel}</label>
                  <SelectWithOther id={`${formUid}-f6`} name="selectwithother_field_6"
                    value={
                      selectedGradePreset === "أخرى (تحديد مخصص)"
                        ? customGradeText || "__other__"
                        : selectedGradePreset
                    }
                    onChange={(val) => {
                      if (selectableGrades.includes(val)) {
                        setSelectedGradePreset(val);
                        setCustomGradeText("");
                      } else {
                        setSelectedGradePreset("أخرى (تحديد مخصص)");
                        setCustomGradeText(val === "__other__" ? "" : val);
                      }
                    }}
                    options={selectableGrades}
                    otherOptionLabel="تحديد صنف / فئة مخصصة"
                    customPlaceholder="مثال: كرتون جملة درجة ممتازة..."
                    className="w-full rounded-xl border border-slate-300 bg-transparent px-2.5 py-2 font-bold"
                  />
                </div>
              </div>

              {/* Customer Selection & Quick Creator */}
              <div className="space-y-2">
                {clientOptions.length > 0 && (
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label htmlFor={`${formUid}-f7`} className="font-semibold">اختيار عميل مسجل (شجرة الذمم)</label>
                      <button
                        type="button"
                        onClick={() => setQuickClientOpen(true)}
                        className="text-[11px] font-extrabold text-emerald-600 hover:underline inline-flex items-center gap-0.5"
                      >
                        <Plus className="w-3 h-3" />
                        <span>عميل جديد</span>
                      </button>
                    </div>
                    <select id={`${formUid}-f7`} name="select_field_7"
                      value=""
                      onChange={(e) => {
                        const selected = clientOptions.find((c) => c.id === e.target.value);
                        if (selected) {
                          setCustomer(selected.nameAr);
                          setPhone(selected.phone || "777000000");
                        }
                      }}
                      className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-1.5"
                    >
                      <option value="">— اختر عميلاً مسجلاً لتعبئة بياناته آلياً —</option>
                      {clientOptions.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.code} — {c.nameAr} ({c.phone}){c.pricingTier ? ` • ${c.pricingTier}` : ""}
                        </option>
                      ))}
                    </select>
                    {matchedCustomerOption && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] pt-1">
                        <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200 font-bold">
                          الشريحة السعرية:{" "}
                          {matchedCustomerOption.pricingTier === "BULK_WHOLESALE"
                            ? "جملة كبرى (BULK_WHOLESALE)"
                            : matchedCustomerOption.pricingTier === "PARTIAL_RETAIL"
                              ? "تجزئة / قطاعي (PARTIAL_RETAIL)"
                              : matchedCustomerOption.pricingTier === "VIP_DISTRIBUTOR"
                                ? "موزع معتمد VIP (VIP_DISTRIBUTOR)"
                                : matchedCustomerOption.pricingTier || "WHOLESALE"}
                        </span>
                        {(matchedCustomerOption.creditLimit || 0) > 0 && (
                          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 font-mono font-bold">
                            الحد الائتماني: {fmtNum(matchedCustomerOption.creditLimit || 0)} | المتاح:{" "}
                            {fmtNum(Math.max(0, (matchedCustomerOption.creditLimit || 0) - (matchedCustomerOption.totalReceivable || 0)))}
                          </span>
                        )}
                      </div>
                    )}
                    {(hasOverdueBalance || creditLimitExceeded) && (
                      <div className="mt-1.5 p-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-700 text-rose-800 dark:text-rose-200 text-[11px] font-bold space-y-0.5">
                        {hasOverdueBalance && (
                          <div>
                            ⚠️ تنبيه رصيد متأخر السداد: يوجد {matchedCustomerOption?.overdueInvoiceCount || 0} فاتورة متأخرة بإجمالي{" "}
                            {fmtNum(matchedCustomerOption?.overdueBalance || 0)} YER.
                          </div>
                        )}
                        {creditLimitExceeded && (
                          <div>
                            ⚠️ تنبيه تجاوز الحد الائتماني: الرصيد المتوقع ({fmtNum(projectedCustomerReceivable)} YER) يتجاوز الحد المعتمد (
                            {fmtNum(matchedCustomerOption?.creditLimit || 0)} YER).
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label htmlFor="saleCustomerInput" className="font-semibold">اسم العميل</label>
                      {clientOptions.length === 0 && (
                        <button
                          type="button"
                          onClick={() => setQuickClientOpen(true)}
                          className="text-[11px] font-extrabold text-emerald-600 hover:underline inline-flex items-center gap-0.5"
                        >
                          <Plus className="w-3 h-3" />
                          <span>عميل جديد</span>
                        </button>
                      )}
                    </div>
                    <input name="saleCustomerInput"
                      id="saleCustomerInput"
                      value={customer}
                      onChange={(e) => setCustomer(e.target.value)}
                      type="text"
                      placeholder="مثال: عميل جملة أو منفذ بيع"
                      className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 font-bold"
                    />
                  </div>
                  <div>
                    <label htmlFor={`${formUid}-f9`} className="block font-semibold mb-1">رقم هاتف العميل</label>
                    <PhoneContactInput id={`${formUid}-f9`} name="phonecontactinput_field_9"
                      testId="sales-customer-phone"
                      value={phone}
                      onChange={setPhone}
                      onContactSelected={(c) => {
                        if (!customer.trim() && c.name) setCustomer(c.name);
                      }}
                      fallbackContacts={clientOptions.map((c) => ({
                        id: c.id,
                        name: c.nameAr,
                        phone: c.phone,
                        subtitle: c.code,
                      }))}
                      placeholder="777000000"
                      inputClassName="flex-1 min-w-0 rounded-xl border border-slate-300 bg-transparent px-3 py-2 font-mono text-right"
                    />
                  </div>
                </div>
              </div>

              <QuickMasterCreateModal
                open={quickClientOpen}
                mode="customer"
                currentUser={currentUser}
                onClose={() => setQuickClientOpen(false)}
                onCreatedCustomer={(created) => {
                  setClientOptions((prev) => [...prev, created]);
                  setCustomer(created.nameAr);
                  setPhone(created.phone || "777000000");
                }}
                onToast={onToast}
              />

              {/* Pricing & Quantities */}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor={`${formUid}-f10`} className="block font-semibold mb-1">الكمية المباعة (وحدات القياس)</label>
                  <input id={`${formUid}-f10`} name="number_field_10"
                    value={bundles}
                    onChange={(e) => setBundles(e.target.value)}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 font-bold tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor={`${formUid}-f11`} className="block font-semibold mb-1">سعر الوحدة</label>
                  <input id={`${formUid}-f11`} name="number_field_11"
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                    type="number"
                    inputMode="numeric"
                    min={0}
                    className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 font-bold tabular-nums"
                  />
                </div>
              </div>

              {liveStockCheck.hasTrackedBatches && (
                <div
                  className={`rounded-xl border p-2.5 text-[11px] space-y-1.5 ${!liveStockCheck.withinStock && (Number(bundles) || 0) > 0
                    ? "bg-rose-50 dark:bg-rose-950/30 border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-200"
                    : "bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200"
                    }`}
                >
                  <div className="font-bold flex items-center justify-between gap-2 flex-wrap">
                    <span>المتاح بالمخزون لهذه الدفعة والصنف:</span>
                    <bdi dir="ltr" className="font-mono font-black">
                      {fmtNum(liveStockCheck.availableBundles)} {terms.unitSingular}
                    </bdi>
                  </div>
                  {!liveStockCheck.withinStock && (Number(bundles) || 0) > 0 && (
                    <>
                      <div className="font-semibold">
                        ⚠️ الكمية المطلوبة تتجاوز الرصيد المتاح بعجز {fmtNum(liveStockCheck.shortageBundles)} {terms.unitSingular}.
                      </div>
                      {canOverrideStock && (
                        <label className="flex items-center gap-2 pt-1 font-bold cursor-pointer">
                          <input id={`${formUid}-f19`} name="checkbox_field_19"
                            type="checkbox"
                            checked={allowNegativeStock}
                            onChange={(e) => setAllowNegativeStock(e.target.checked)}
                            className="rounded border-rose-400"
                          />
                          <span>اعتماد التجاوز المحاسبي والبيع على المكشوف (تسجيل بالرقابة)</span>
                        </label>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* Total, Credit (Cash), Debit (Receivable) */}
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label htmlFor={`${formUid}-f12`} className="block font-semibold mb-1">الإجمالي (=P*Q)</label>
                  <input id={`${formUid}-f12`} name="text_field_12"
                    value={fmtNum(preview.totalAmount)}
                    type="text"
                    readOnly
                    className="w-full rounded-xl border border-slate-200 bg-slate-100 dark:bg-slate-800 px-2.5 py-2 font-bold tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor={`${formUid}-f13`} className="block font-semibold mb-1">دائن (مقبوض نقد/بنك)</label>
                  <input id={`${formUid}-f13`} name="number_field_13"
                    value={credit}
                    onChange={(e) => setCredit(e.target.value)}
                    type="number"
                    inputMode="numeric"
                    min={0}
                    className="w-full rounded-xl border border-emerald-300 bg-emerald-50/30 dark:bg-emerald-950/20 px-2.5 py-2 font-black text-emerald-700 dark:text-emerald-300 tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor={`${formUid}-f14`} className="block font-semibold mb-1">مدين (متبقي آجل)</label>
                  <input id={`${formUid}-f14`} name="text_field_14"
                    value={fmtNum(preview.debitReceivable)}
                    type="text"
                    readOnly
                    className="w-full rounded-xl border border-rose-200 bg-rose-50/50 dark:bg-rose-950/20 px-2.5 py-2 font-black text-rose-600 tabular-nums"
                  />
                </div>
              </div>

              {/* Accounting Direction Selector for Revenue */}
              <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40">
                <AccountingDirectionSelector
                  label="توجيه حساب الإيراد (Revenue Direction)"
                  allowedTypes={["REVENUE"]}
                  defaultParentCode="411100"
                  value={{
                    accountCode: revenueAccountCode,
                    isCustom: Boolean(customRevenueAccount),
                    customAccount: customRevenueAccount,
                  }}
                  onChange={(val: AccountingDirectionValue) => {
                    if (val.isCustom) {
                      setCustomRevenueAccount(val.customAccount);
                      setRevenueAccountCode(val.accountCode || val.customAccount?.code || "411101");
                    } else {
                      setCustomRevenueAccount(undefined);
                      setRevenueAccountCode(val.accountCode || "411101");
                    }
                  }}
                />
              </div>

              {/* Treasury / Cash Destination Account */}
              {Number(credit) > 0 && (
                <div>
                  <label htmlFor={`${formUid}-f15`} className="block font-semibold mb-1">
                    الخزينة / الحساب البنكي المودع به (حساب التحصيل)
                  </label>
                  <select id={`${formUid}-f15`} name="select_field_15"
                    value={treasuryAccountId}
                    onChange={(e) => setTreasuryAccountId(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 font-bold"
                  >
                    {treasuryAccounts.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} (رصيد: {fmtNum(t.balance)} YER)
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Date & Voucher No */}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor={`${formUid}-f16`} className="block font-semibold mb-1">
                    تاريخ عملية البيع{" "}
                    {editingId && !canEditDate && (
                      <span className="text-[10px] text-amber-600">(مقفل حسب الصلاحية)</span>
                    )}
                  </label>
                  <UasDateInput id={`${formUid}-f16`} name="uasdateinput_field_16"
                    value={date}
                    onChange={setDate}
                    disabled={Boolean(editingId) && !canEditDate}
                    allowClear={false}
                  />
                </div>
                <div>
                  <label htmlFor={`${formUid}-f17`} className="block font-semibold mb-1">رقم سند القبض</label>
                  <input id={`${formUid}-f17`} name="text_field_17"
                    value={voucherNo}
                    onChange={(e) => setVoucherNo(e.target.value)}
                    type="text"
                    className="w-full rounded-xl border border-slate-300 bg-transparent px-2.5 py-2 font-mono"
                  />
                </div>
              </div>

              <div>
                <label htmlFor={`${formUid}-f18`} className="block font-semibold mb-1">ملاحظات</label>
                <input id={`${formUid}-f18`} name="text_field_18"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  type="text"
                  placeholder="ملاحظات البيع، موقع التسليم، أو اتفاقيات السداد"
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
                />
              </div>

              <CostCenterSelector id={`${formUid}-f20`} name="costcenterselector_field_20" value={costCenterId} onChange={setCostCenterId} />
              <SaveDraftButton
                module="SALES"
                formType="SALES_INVOICE"
                entityId={editingId}
                getTitleAr={() => `مسودة بيع — ${customer.trim() || "عميل"}`}
                getPayload={() => ({ projectId, subProjectId, harvest, customer, phone, grade: selectedGradePreset === "أخرى (تحديد مخصص)" ? customGradeText.trim() || "درجة مخصصة" : selectedGradePreset, bundles: Number(bundles) || 0, price: Number(price) || 0, credit: Number(credit) || 0, date, voucherNo, notes, costCenterId: costCenterId || null })}
                getTotalAmount={() => (Number(bundles) || 0) * (Number(price) || 0)}
                actor={currentUser ? { userId: currentUser.id, userDisplay: currentUser.name, userRole: currentUser.role } : undefined}
                onToast={onToast}
                className="w-full"
              />
              <button
                type="submit"
                className="w-full py-2.5 rounded-xl accent-bg font-extrabold shadow-sm flex items-center justify-center gap-1.5"
              >
                <Plus className="w-4 h-4" />
                <span>{editingId ? "حفظ تعديلات عملية البيع" : "ترحيل عملية البيع وإصدار السند فوراً"}</span>
              </button>
            </form>
          </SlideOverDrawer>

          {/* Main Full-Width Sales Ledger Table & Filter Bar */}
          <div className="card-surface rounded-2xl p-5 space-y-4 overflow-x-auto">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-extrabold">سجل العمليات المفتوحة وإيرادات البيع اليومية</h3>
                <p className="text-xs text-slate-500">
                  عمليات بيع غير مقيدة بعدد، سندات قبض نقدية/آجلة، وترحيل محاسبي لجميع أجيال الدليل
                </p>
                {lastRefreshedAt && (
                  <div className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold mt-0.5">
                    {formatRefreshTimestamp(lastRefreshedAt)}
                  </div>
                )}
              </div>
              <div className="w-full sm:w-auto no-print">
                {/* Mobile Compact Sales Toolbar Dropdown */}
                <div className="md:hidden w-full flex items-center gap-2">
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={openCreateDrawer}
                      className="flex-1 min-h-[42px] px-3.5 py-2 rounded-xl accent-bg text-xs font-extrabold inline-flex items-center justify-center gap-1.5 shadow-sm"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>عملية بيع جديدة</span>
                    </button>
                  )}
                  {onRefreshState && (
                    <button
                      type="button"
                      onClick={() => void handleRefresh()}
                      disabled={refreshing}
                      aria-label="تحديث"
                      className="min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold inline-flex items-center gap-1"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
                    </button>
                  )}
                  <select id={`${formUid}-f21`} name="sales-actions-select"
                    data-testid="sales-actions-select"
                    aria-label="خيارات سجل المبيعات"
                    value=""
                    onChange={(e) => {
                      const act = e.target.value;
                      if (act === "refresh") {
                        void handleRefresh();
                        return;
                      }
                      if (act === "reset_filters") {
                        resetAllFilters();
                        return;
                      }
                      if (act === "client_portal" && onOpenClientPortalAdmin) {
                        onOpenClientPortalAdmin();
                        return;
                      }
                      if (act === "toggle_test") {
                        setHideTestRecords((prev) => !prev);
                        return;
                      }
                      if (act === "export_pdf") {
                        void printUasDocument({
                          titleAr: "تقرير سجل المبيعات والإيرادات اليومية",
                          titleEn: "Sales Ledger & Daily Revenue Report",
                          documentNumber: `RPT-SALES-${new Date().toISOString().slice(0, 10)}`,
                          currency: "YER",
                          status: "POSTED",
                          format: "A4_LANDSCAPE",
                          letterhead: resolveLetterheadFromProfile(enterpriseProfile),
                          summaryCards: [
                            { labelAr: "إجمالي المبيعات", labelEn: "Total Sales", value: `${fmtNum(sumTotal)} ريال`, tone: "indigo" },
                            { labelAr: "التحصيل النقدي", labelEn: "Cash Collected", value: `${fmtNum(sumCredit)} ريال`, tone: "emerald" },
                            { labelAr: "المتبقي الآجل", labelEn: "Receivable", value: `${fmtNum(sumDebit)} ريال`, tone: "rose" },
                            { labelAr: "إجمالي الكمية (الوحدات)", labelEn: "Total Quantity", value: `${fmtNum(sumBundles)} (${visibleSales.length})`, tone: "amber" },
                          ],
                          tables: [
                            {
                              headingAr: "تفاصيل عمليات البيع",
                              headingEn: "Sales Transactions",
                              columns: [
                                { key: "date", labelAr: "التاريخ", labelEn: "Date" },
                                { key: "voucherNo", labelAr: "رقم السند", labelEn: "Voucher" },
                                { key: "customer", labelAr: "العميل", labelEn: "Customer" },
                                { key: "grade", labelAr: "الصنف", labelEn: "Grade" },
                                { key: "bundles", labelAr: "الكمية / الوحدة", labelEn: "Qty / UoM", numeric: true },
                                { key: "price", labelAr: "السعر", labelEn: "Price", numeric: true },
                                { key: "total", labelAr: "الإجمالي", labelEn: "Total", numeric: true },
                                { key: "credit", labelAr: "المدفوع", labelEn: "Paid", numeric: true },
                                { key: "debit", labelAr: "المتبقي", labelEn: "Due", numeric: true },
                              ],
                              rows: visibleSales.map((s) => ({
                                date: formatIsoToDmy(s.date.slice(0, 10)),
                                voucherNo: s.voucherNo || s.sequenceNumber || "—",
                                customer: s.customer,
                                grade: s.grade,
                                bundles: fmtNum(s.bundles),
                                price: fmtNum(s.price),
                                total: fmtNum(s.total),
                                credit: fmtNum(s.credit),
                                debit: fmtNum(s.debit),
                              })),
                              totalsRow: {
                                date: "الإجمالي",
                                bundles: fmtNum(sumBundles),
                                total: fmtNum(sumTotal),
                                credit: fmtNum(sumCredit),
                                debit: fmtNum(sumDebit),
                              },
                            },
                          ],
                        });
                      }
                    }}
                    className="min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-bold text-slate-800 dark:text-slate-100"
                  >
                    <option value="">⋮ خيارات</option>
                    <option value="export_pdf">تصدير تقرير PDF</option>
                    {onOpenClientPortalAdmin && (
                      <option value="client_portal">إدارة بوابة العملاء والطلبات</option>
                    )}
                    {onRefreshState && <option value="refresh">تحديث السجل</option>}
                    <option value="toggle_test">
                      {hideTestRecords
                        ? `إظهار السجلات التجريبية (${hiddenTestSalesCount})`
                        : `إخفاء السجلات التجريبية (${hiddenTestSalesCount})`}
                    </option>
                    <option value="reset_filters">إعادة ضبط الفلاتر</option>
                  </select>
                </div>

                <div className="hidden md:flex flex-wrap items-center gap-2">
                  {onRefreshState && (
                    <button
                      type="button"
                      onClick={() => void handleRefresh()}
                      disabled={refreshing}
                      className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold inline-flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                      title="تحديث سجل المبيعات من الخادم"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
                      <span>تحديث</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void printUasDocument({
                        titleAr: "تقرير سجل المبيعات والإيرادات اليومية",
                        titleEn: "Sales Ledger & Daily Revenue Report",
                        documentNumber: `RPT-SALES-${new Date().toISOString().slice(0, 10)}`,
                        currency: "YER",
                        status: "POSTED",
                        format: "A4_LANDSCAPE",
                        letterhead: resolveLetterheadFromProfile(enterpriseProfile),
                        summaryCards: [
                          { labelAr: "إجمالي المبيعات", labelEn: "Total Sales", value: `${fmtNum(sumTotal)} ريال`, tone: "indigo" },
                          { labelAr: "التحصيل النقدي", labelEn: "Cash Collected", value: `${fmtNum(sumCredit)} ريال`, tone: "emerald" },
                          { labelAr: "المتبقي الآجل", labelEn: "Receivable", value: `${fmtNum(sumDebit)} ريال`, tone: "rose" },
                          { labelAr: "إجمالي الكمية (الوحدات)", labelEn: "Total Quantity", value: `${fmtNum(sumBundles)} (${visibleSales.length})`, tone: "amber" },
                        ],
                        tables: [
                          {
                            headingAr: "تفاصيل عمليات البيع",
                            headingEn: "Sales Transactions",
                            columns: [
                              { key: "date", labelAr: "التاريخ", labelEn: "Date" },
                              { key: "voucherNo", labelAr: "رقم السند", labelEn: "Voucher" },
                              { key: "customer", labelAr: "العميل", labelEn: "Customer" },
                              { key: "grade", labelAr: "الصنف", labelEn: "Grade" },
                              { key: "bundles", labelAr: "الكمية / الوحدة", labelEn: "Qty / UoM", numeric: true },
                              { key: "price", labelAr: "السعر", labelEn: "Price", numeric: true },
                              { key: "total", labelAr: "الإجمالي", labelEn: "Total", numeric: true },
                              { key: "credit", labelAr: "المدفوع", labelEn: "Paid", numeric: true },
                              { key: "debit", labelAr: "المتبقي", labelEn: "Due", numeric: true },
                            ],
                            rows: visibleSales.map((s) => ({
                              date: formatIsoToDmy(s.date.slice(0, 10)),
                              voucherNo: s.voucherNo || s.sequenceNumber || "—",
                              customer: s.customer,
                              grade: s.grade,
                              bundles: fmtNum(s.bundles),
                              price: fmtNum(s.price),
                              total: fmtNum(s.total),
                              credit: fmtNum(s.credit),
                              debit: fmtNum(s.debit),
                            })),
                            totalsRow: {
                              date: "الإجمالي",
                              bundles: fmtNum(sumBundles),
                              total: fmtNum(sumTotal),
                              credit: fmtNum(sumCredit),
                              debit: fmtNum(sumDebit),
                            },
                          },
                        ],
                      })
                    }
                    className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold inline-flex items-center gap-1 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>تقرير PDF</span>
                  </button>
                  {onOpenClientPortalAdmin && (
                    <button
                      type="button"
                      data-testid="sales-open-portal-admin"
                      onClick={onOpenClientPortalAdmin}
                      className="px-3 py-1.5 rounded-xl border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 text-xs font-extrabold inline-flex items-center gap-1 hover:bg-emerald-100 dark:hover:bg-emerald-950/60 transition"
                    >
                      <Users className="w-3.5 h-3.5" />
                      <span>بوابة العملاء والطلبات</span>
                    </button>
                  )}
                  <ActionOverflowMenu
                    testId="sales-toolbar-overflow"
                    label="خيارات المبيعات"
                    size="sm"
                    items={[
                      {
                        id: "toggle-test",
                        label: hideTestRecords
                          ? `إظهار السجلات التجريبية (${hiddenTestSalesCount})`
                          : `إخفاء السجلات التجريبية (${hiddenTestSalesCount})`,
                        hidden: hiddenTestSalesCount === 0 && !hideTestRecords,
                        onClick: () => setHideTestRecords((prev) => !prev),
                      },
                      {
                        id: "reset-filters",
                        label: "إعادة ضبط الفلاتر",
                        icon: <RotateCcw className="w-3.5 h-3.5" />,
                        hidden: !hasActiveFilters,
                        onClick: resetAllFilters,
                      },
                    ]}
                  />
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={openCreateDrawer}
                      className="px-3.5 py-1.5 rounded-xl accent-bg text-xs font-extrabold inline-flex items-center gap-1.5 shadow-sm"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>عملية بيع جديدة</span>
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Dynamic Multi-Filter Bar */}
            <div className={`grid grid-cols-1 sm:grid-cols-2 ${isHarvestMode ? "lg:grid-cols-5" : "lg:grid-cols-3"} gap-2.5 text-xs no-print border-t border-b border-slate-200 dark:border-slate-800 py-3 items-center`}>
              {/* Project & Sub-Project Filters (Legacy HARVEST mode only) */}
              {isHarvestMode && (
                <>
                  <select id={`${formUid}-f22`} name="select_field_22" aria-label="اختيار قيمة"
                    value={filterProject}
                    onChange={(e) => {
                      setFilterProject(e.target.value);
                      setFilterSubProject("ALL");
                    }}
                    className="w-full min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 font-bold"
                  >
                    <option value="ALL">كافة المشاريع</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>

                  <select id={`${formUid}-f23`} name="select_field_23" aria-label="اختيار قيمة"
                    value={filterSubProject}
                    onChange={(e) => setFilterSubProject(e.target.value)}
                    className="w-full min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 font-semibold"
                  >
                    <option value="ALL">كافة القطاعات الفرعية</option>
                    {projects
                      .flatMap((p) => (filterProject === "ALL" || p.id === filterProject ? p.subProjects || [] : []))
                      .map((sp) => (
                        <option key={sp.id} value={sp.id}>
                          {sp.code ? `${sp.code} • ${sp.nameAr}` : sp.nameAr}
                        </option>
                      ))}
                  </select>
                </>
              )}

              {/* Sales Officer Filter */}
              <select id={`${formUid}-f24`} name="select_field_24" aria-label="اختيار قيمة"
                value={filterOfficer}
                onChange={(e) => setFilterOfficer(e.target.value)}
                className="w-full min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 font-semibold"
              >
                <option value="ALL">كافة مسؤولي المبيعات</option>
                {officerOptions.map((off) => (
                  <option key={off} value={off}>
                    {off}
                  </option>
                ))}
              </select>

              {/* Date Filter (dd / mm / yyyy) */}
              <UasDateInput id={`${formUid}-f25`} name="uasdateinput_field_25"
                value={filterDate}
                onChange={setFilterDate}
                placeholder="تصفية: يوم / شهر / سنة"
                ariaLabel="تصفية المبيعات بالتاريخ"
                inputClassName="min-h-[36px]"
              />

              {/* Free Text Search */}
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute right-2.5 top-3 text-slate-400" />
                <input id={`${formUid}-f26`} name="text_field_26" aria-label="بحث بالرقم أو العميل أو السند"
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="بحث بالرقم أو العميل أو السند..."
                  className="w-full min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent pr-8 pl-2 py-1.5 text-xs"
                />
              </div>
            </div>

            {visibleSales.length === 0 ? (
              <EmptyState
                title="لا توجد عمليات بيع مسجلة ضمن هذه المعايير"
                description={
                  hasActiveFilters
                    ? "هناك فلاتر نشطة حالياً قد تخفي السجلات. يمكنك إعادة ضبط الفلاتر أو تسجيل عملية بيع جديدة."
                    : "ابدأ بتسجيل أول عملية بيع لمتابعة المبيعات النقدية والآجلة وكشوفات العملاء."
                }
                actionLabel={
                  hasActiveFilters
                    ? "إعادة ضبط الفلاتر"
                    : !readOnly
                      ? "عملية بيع جديدة"
                      : undefined
                }
                onAction={
                  hasActiveFilters
                    ? resetAllFilters
                    : !readOnly
                      ? openCreateDrawer
                      : undefined
                }
              />
            ) : (
              <table className="w-full text-xs text-right border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-700 bg-slate-100/90 dark:bg-slate-800/90 text-slate-600 dark:text-slate-300">
                    <th className="p-2.5 w-8 no-print">
                      <BulkTableHeaderCheckbox
                        visibleCount={salesBulk.visibleCount}
                        allVisibleSelected={salesBulk.allVisibleSelected}
                        someVisibleSelected={salesBulk.someVisibleSelected}
                        onToggleAllVisible={salesBulk.toggleAllVisible}
                        testId="sales-table-select-all"
                      />
                    </th>
                    <th className="p-2.5">رقم العملية / التسلسل</th>
                    <th className="p-2.5">المسؤول / الوردية</th>
                    <th className="p-2.5">اسم العميل والهاتف</th>
                    <th className="p-2.5">الدرجة</th>
                    <th className="p-2.5">الكمية / الوحدة</th>
                    <th className="p-2.5">السعر</th>
                    <th className="p-2.5">الإجمالي</th>
                    <th className="p-2.5">دائن (مقبوض)</th>
                    <th className="p-2.5">مدين (متبقي)</th>
                    <th className="p-2.5">التاريخ / السند / الخزينة</th>
                    <th className="p-2.5 no-print">الإجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                  {visibleSales.map((s) => {
                    const proj = projects.find((p) => p.id === s.projectId);
                    const sp = proj?.subProjects?.find((x) => x.id === s.subProjectId);
                    const displaySeq = s.sequenceNumber || s.batch;
                    return (
                      <tr
                        key={s.id}
                        className={`hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition ${salesBulk.isSelected(s.id) ? "bg-emerald-50/50 dark:bg-emerald-950/20" : ""
                          }`}
                      >
                        <td className="p-2.5 no-print">
                          <BulkRowCheckbox
                            rowId={s.id}
                            label={displaySeq}
                            checked={salesBulk.isSelected(s.id)}
                            onToggle={salesBulk.toggleOne}
                            uidPrefix={`${formUid}-sale`}
                          />
                        </td>
                        <td className="p-2.5">
                          <div className="font-mono font-black text-sky-700 dark:text-sky-300">
                            {displaySeq}
                          </div>
                          <div className="text-[11px] text-slate-500 font-semibold">
                            {proj ? proj.name : ""} ({s.harvest})
                          </div>
                          {sp && (
                            <span className="inline-block mt-0.5 text-[10px] font-mono px-1.5 py-0.2 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                              {sp.code ? `${sp.code} • ${sp.nameAr}` : sp.nameAr}
                            </span>
                          )}
                        </td>
                        <td className="p-2.5">
                          <span className="inline-flex items-center gap-1 font-bold text-slate-800 dark:text-slate-200">
                            <Users className="w-3 h-3 text-indigo-500" />
                            <span>{s.salesOfficerTitle || "مسؤول المبيعات"}</span>
                          </span>
                          {s.dailyBatchLabel && s.dailyBatchLabel !== displaySeq && (
                            <div className="text-[10px] text-slate-500">{s.dailyBatchLabel}</div>
                          )}
                        </td>
                        <td className="p-2.5">
                          <div className="font-extrabold text-slate-900 dark:text-slate-100">{s.customer}</div>
                          <div className="text-[11px] text-slate-500 font-mono">📞 {s.phone}</div>
                        </td>
                        <td className="p-2.5">
                          <span className="accent-badge px-2 py-0.5 rounded text-[11px] font-bold">
                            {s.grade}
                          </span>
                        </td>
                        <td className="p-2.5 font-bold tabular-nums">{fmtNum(s.bundles)}</td>
                        <td className="p-2.5 tabular-nums font-mono">{fmtNum(s.price)}</td>
                        <td className="p-2.5 font-black tabular-nums">{fmtNum(s.total)}</td>
                        <td className="p-2.5 text-emerald-600 font-extrabold tabular-nums">{fmtNum(s.credit)}</td>
                        <td className="p-2.5 text-rose-600 font-extrabold tabular-nums">{fmtNum(s.debit)}</td>
                        <td className="p-2.5">
                          <div className="font-mono text-slate-700 dark:text-slate-300">
                            <bdi dir="ltr">{formatIsoToDmy(s.date.slice(0, 10))}</bdi>
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono flex items-center gap-1 flex-wrap">
                            <span>سند: {s.voucherNo}</span>
                            {isSyntheticTestRecord(s) && (
                              <span className="px-1.5 py-0.2 rounded text-[9px] font-bold bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                                تجريبي
                              </span>
                            )}
                          </div>
                          {s.treasuryName && (
                            <div className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold">
                              🏦 {s.treasuryName}
                            </div>
                          )}
                        </td>
                        <td className="p-2.5 no-print">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onOpenSaleVoucher(s)}
                              className="px-2.5 py-1 rounded-lg accent-bg text-[11px] font-extrabold shadow-sm"
                            >
                              سند QR
                            </button>
                            {!readOnly && (
                              <ActionOverflowMenu
                                size="xs"
                                align="end"
                                label="خيارات عملية البيع"
                                items={[
                                  {
                                    id: "edit",
                                    label: "تعديل العملية",
                                    icon: <Pencil className="w-3.5 h-3.5" />,
                                    hidden: !(canEditRecords && onEditSale),
                                    onClick: () => openEditDrawer(s),
                                  },
                                  {
                                    id: "delete",
                                    label: "حذف العملية",
                                    icon: <Trash2 className="w-3.5 h-3.5" />,
                                    tone: "danger",
                                    confirmTitle: "حذف عملية البيع",
                                    confirmMessage: `هل أنت متأكد من حذف عملية البيع (${s.voucherNo}) للعميل ${s.customer} بمبلغ ${fmtNum(s.total)} ريال؟`,
                                    onClick: () => onDeleteSale(s.id),
                                  },
                                ]}
                              />
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="font-black bg-slate-100 dark:bg-slate-800/60 tabular-nums border-t-2 border-slate-300 dark:border-slate-700">
                  <tr>
                    <td colSpan={5} className="p-2.5 text-slate-800 dark:text-slate-200">
                      الإجمالي الكلي للعمليات المعروضة ({visibleSales.length} عملية)
                    </td>
                    <td className="p-2.5 text-sky-700 dark:text-sky-300">{fmtNum(sumBundles)}</td>
                    <td className="p-2.5">—</td>
                    <td className="p-2.5 text-slate-900 dark:text-slate-100">{fmtNum(sumTotal)} ريال</td>
                    <td className="p-2.5 text-emerald-600">{fmtNum(sumCredit)} ريال</td>
                    <td className="p-2.5 text-rose-600">{fmtNum(sumDebit)} ريال</td>
                    <td colSpan={2} />
                  </tr>
                </tfoot>
              </table>
            )}
            <StickyBulkActionBar
              selectedCount={salesBulk.selectedCount}
              onClearSelection={salesBulk.clearSelection}
              busy={bulkSalesBusy}
              itemLabelPlural="عملية"
              testId="sales-sticky-bulk-bar"
              actions={[
                {
                  id: "sales-export-csv",
                  label: "تصدير المحدد (CSV)",
                  tone: "primary",
                  icon: <Download className="w-3.5 h-3.5" />,
                  onClick: handleBulkExportSalesCsv,
                },
                {
                  id: "sales-delete-selected",
                  label: "حذف / عكس المحدد",
                  tone: "danger",
                  icon: <Trash2 className="w-3.5 h-3.5" />,
                  hidden: readOnly,
                  onClick: handleBulkDeleteSales,
                },
              ]}
            />
          </div>
        </>
      )}
      <ConfirmActionModal
        open={confirmBulkDeleteOpen}
        dir="rtl"
        tone="danger"
        busy={bulkSalesBusy}
        title="تأكيد حذف / عكس المبيعات المحددة"
        description={`هل أنت متأكد من حذف / عكس ${salesBulk.selectedIds.length} عملية بيع محددة؟`}
        confirmLabel="حذف / عكس"
        cancelLabel="إلغاء"
        onCancel={() => setConfirmBulkDeleteOpen(false)}
        onConfirm={async () => {
          setConfirmBulkDeleteOpen(false);
          await executeBulkDeleteSales();
        }}
      />
      {confirmDialog}
    </section>
  );
}
