"use client";

type UasProject = { id: string; code?: string; name: string; nameAr?: string; nameEn?: string; type?: string; parentProjectId?: string; estimatedValue?: number; plannedHarvests?: number; notes?: string; spentAmount?: number; revenueAmount?: number; harvests: string[]; harvestCycles?: Array<{ id: string; name: string; sortOrder: number; isLocked: boolean }>; subProjects?: Array<{ id: string; code?: string; nameAr: string; nameEn?: string; budget?: number; status?: string; notes?: string }> };

import { useConfirmAction } from "@/components/ui/useConfirmAction";
import {
  clearIntentIdempotencyKey,
  getIntentIdempotencyKey,
} from "@/lib/idempotencyClient";

import { CostCenterSelector } from "@/components/CostCenterSelector";
import { SaveDraftButton } from "@/components/SaveDraftButton";
import { PhoneContactInput } from "@/components/PhoneContactInput";

import React, { useId, useCallback, useEffect, useRef, useState } from "react";
import { PaymentAttachmentField } from "@/components/payments/PaymentAttachmentField";
import { applySuggestionsToForm, type PaymentFieldSuggestions } from "@/lib/attachments/paymentAttachment";
import {
  Archive,
  CheckCircle2,
  ClipboardCheck,
  Edit3,
  FileText,
  PackageCheck,
  Phone,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Send,
  ShoppingCart,
  Store,
  Trash2,
  Wallet,
} from "lucide-react";
import { fmtNum } from "@/lib/formulas";
import type { UasTreasuryAccount, UasUser, VoucherModalPayload } from "@/types/uas";
import { SlideOverDrawer } from "@/components/SlideOverDrawer";
import { EmptyState } from "@/components/EmptyState";
import { QuickMasterCreateModal } from "@/components/QuickMasterCreateModal";
import { SelectWithOther } from "@/components/SelectWithOther";
import { BankPayoutModal, type PayoutInitialData } from "@/components/BankPayoutModal";
import {
  AccountingDirectionSelector,
  type CustomAccountPayload,
} from "@/components/AccountingDirectionSelector";
import { ActionOverflowMenu } from "@/components/ActionOverflowMenu";
import { UasDateInput } from "@/components/UasDateInput";
import { formatRefreshTimestamp } from "@/lib/uiFormatters";
import { filterOutSyntheticTestRecords, isSyntheticTestRecord } from "@/lib/testRecordHygiene";
import type { TradingSectorMode } from "@/lib/sectorTerminology";

interface VendorItem {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string | null;
  phone: string;
  email: string | null;
  taxRegistration: string | null;
  account: { id: string; code: string; nameAr: string };
  poCount: number;
  billCount: number;
  totalBilled: number;
  totalPaid: number;
  totalDue: number;
  isActive?: boolean;
  archivedAt?: string | null;
}

interface PurchaseOrderItem {
  id: string;
  poNumber: string;
  vendorId: string;
  vendor: { id: string; code: string; nameAr: string; phone: string };
  projectId: string;
  project: { id: string; code: string; nameAr: string };
  subProject?: { id: string; code: string; nameAr: string } | null;
  date: string;
  status: string;
  grandTotal: number;
  currency: string;
  notes: string | null;
  items: Array<{ id: string; description: string; unit: string; quantity: number; unitPrice: number; totalPrice: number }>;
  goodsReceipts: Array<{
    id: string;
    grnNumber: string;
    receivedDate: string;
    receivedTotal: number;
    orderedTotalQty?: number | null;
    receivedTotalQty?: number | null;
    invoicedTotalQty?: number | null;
    qtyVariance?: number | null;
    hasVariance: boolean;
    deliveryNoteRef?: string | null;
    shipmentRef?: string | null;
    palletCount?: number | null;
    cartonCount?: number | null;
    whZone?: string | null;
    zoneLocation?: string | null;
    zoneBin?: string | null;
    locationPath?: string;
  }>;
  threeWayMatch: {
    hasGrn: boolean;
    receivedTotal: number;
    billedTotal: number;
    matched: boolean;
    varianceAmount: number;
    orderedTotalQty?: number;
    receivedTotalQty?: number;
    invoicedTotalQty?: number;
    qtyVariance?: number;
    varianceStatus?: string;
  };
}

interface VendorBillItem {
  id: string;
  billNumber: string;
  vendorId: string;
  vendor: { id: string; code: string; nameAr: string; phone: string };
  projectId: string;
  project: { id: string; code: string; nameAr: string };
  subProjectId?: string | null;
  subProject?: { id: string; code: string; nameAr: string } | null;
  poNumber: string | null;
  date: string;
  status: string;
  totalAmount: number;
  paidAmount: number;
  balanceDue: number;
  currency: string;
  isInventory: boolean;
  threeWayStatus: string;
  notes: string | null;
  paymentCount?: number;
}

interface PaymentVoucherItem {
  id: string;
  voucherNumber: string;
  date: string;
  vendorId?: string;
  vendor: { id: string; code: string; nameAr: string; phone: string };
  billId?: string | null;
  bill: { id: string; billNumber: string; totalAmount: number; balanceDue: number } | null;
  treasuryId?: string;
  treasury: { id: string; code: string; nameAr: string; currency: string };
  projectId?: string | null;
  project?: { id: string; code: string; nameAr: string } | null;
  subProjectId?: string | null;
  subProject?: { id: string; code: string; nameAr: string } | null;
  amount: number;
  transferFee?: number;
  currency: string;
  referenceNumber: string | null;
  notes: string | null;
  qrVerificationHash: string | null;
}

interface ProcurementTabProps {
  projects: UasProject[];
  treasuryAccounts: UasTreasuryAccount[];
  currentUser: UasUser;
  sector?: TradingSectorMode;
  selectedProjectId: string;
  selectedSubProjectId?: string;
  readOnly?: boolean;
  canApprove?: boolean;
  canEditRecords?: boolean;
  canEditDate?: boolean;
  onOpenVoucher: (payload: VoucherModalPayload) => void;
  onRefreshState: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function ProcurementTab({
  projects,
  treasuryAccounts,
  currentUser,
  sector = "COMMERCIAL",
  selectedProjectId,
  selectedSubProjectId = "ALL",
  readOnly = false,
  canApprove = true,
  canEditRecords = false,
  canEditDate = false,
  onOpenVoucher,
  onRefreshState,
  onToast,
}: ProcurementTabProps) {
  const formUid = useId();
  const { confirmAction, confirmDialog } = useConfirmAction("rtl");
  void sector;
  const [subTab, setSubTab] = useState<"pos" | "bills" | "payments" | "vendors">(() => {
    if (typeof window !== "undefined") {
      const stored = window.sessionStorage.getItem("uas_procurement_subtab");
      if (stored === "pos" || stored === "bills" || stored === "payments" || stored === "vendors") {
        return stored;
      }
    }
    return "pos";
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (detail === "pos" || detail === "bills" || detail === "payments" || detail === "vendors") {
        setSubTab(detail);
      }
    };
    window.addEventListener("uas:procurement-subtab", handler);
    return () => window.removeEventListener("uas:procurement-subtab", handler);
  }, []);
  const selectSubTab = (next: "pos" | "bills" | "payments" | "vendors") => {
    setSubTab(next);
    if (typeof window !== "undefined") {
      try {
        window.sessionStorage.setItem("uas_procurement_subtab", next);
      } catch {
        // ignore storage errors
      }
      window.dispatchEvent(new CustomEvent("uas:procurement-subtab", { detail: next }));
    }
  };

  const [drawerKind, setDrawerKind] = useState<null | "po" | "bill" | "payment" | "vendor">(null);
  const [vendors, setVendors] = useState<VendorItem[]>([]);
  const [pos, setPos] = useState<PurchaseOrderItem[]>([]);
  const [bills, setBills] = useState<VendorBillItem[]>([]);
  const [payments, setPayments] = useState<PaymentVoucherItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [procSubmitting, setProcSubmitting] = useState(false);
  const [grnBusyPoId, setGrnBusyPoId] = useState<string | null>(null);
  const intentKeysRef = useRef(new Map<string, string>());

  // Bank Payout Execution state
  const [payoutModalOpen, setPayoutModalOpen] = useState(false);
  const [payoutInitialData, setPayoutInitialData] = useState<PayoutInitialData | null>(null);
  const [executedDispatches, setExecutedDispatches] = useState<Record<string, string>>({});

  // Add / Edit Vendor state
  const [editingVendorId, setEditingVendorId] = useState<string | null>(null);
  const [editingPoId, setEditingPoId] = useState<string | null>(null);
  const [editingBillId, setEditingBillId] = useState<string | null>(null);
  const [editingPaymentId, setEditingPaymentId] = useState<string | null>(null);
  const [poDate, setPoDate] = useState(new Date().toISOString().slice(0, 10));
  const [billDate, setBillDate] = useState(new Date().toISOString().slice(0, 10));
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0, 10));
  const [vNameAr, setVNameAr] = useState("");
  const [vNameEn, setVNameEn] = useState("");
  const [vPhone, setVPhone] = useState("");
  const [vTax, setVTax] = useState("");
  const [vCostCenterId, setVCostCenterId] = useState("");
  const [quickVendorTarget, setQuickVendorTarget] = useState<null | "po" | "bill" | "payment">(null);

  // Create PO state
  const [poVendorId, setPoVendorId] = useState("");
  const [poProjectId, setPoProjectId] = useState(projects[0]?.id || "");
  const [poSubProjectId, setPoSubProjectId] = useState("");
  const [poDesc, setPoDesc] = useState("");
  const [poUnit, setPoUnit] = useState("وحدة");
  const [poQty, setPoQty] = useState("");
  const [poUnitPrice, setPoUnitPrice] = useState("");
  const [poCurrency, setPoCurrency] = useState("YER");
  const [poNotes, setPoNotes] = useState("");
  const [poItemId, setPoItemId] = useState("");
  const [poCatalogQuery, setPoCatalogQuery] = useState("");
  const [catalogItems, setCatalogItems] = useState<
    Array<{
      id: string;
      sku: string;
      barcode?: string | null;
      nameAr: string;
      purchasePrice?: number | string;
      wholesalePrice?: number | string;
      baseUnit?: { nameAr?: string } | null;
    }>
  >([]);

  // Inline GRN Manifest / Location / Qty Variance Form state
  const [activeGrnPoId, setActiveGrnPoId] = useState<string | null>(null);
  const [grnReceivedTotalQty, setGrnReceivedTotalQty] = useState("");
  const [grnDeliveryNoteRef, setGrnDeliveryNoteRef] = useState("");
  const [grnShipmentRef, setGrnShipmentRef] = useState("");
  const [grnPalletCount, setGrnPalletCount] = useState("");
  const [grnCartonCount, setGrnCartonCount] = useState("");
  const [grnWhZone, setGrnWhZone] = useState("");
  const [grnZoneLocation, setGrnZoneLocation] = useState("");
  const [grnZoneBin, setGrnZoneBin] = useState("");
  const [grnWarehouseNotes, setGrnWarehouseNotes] = useState("");

  // Create Vendor Bill state
  const [billVendorId, setBillVendorId] = useState("");
  const [billProjectId, setBillProjectId] = useState(projects[0]?.id || "");
  const [billSubProjectId, setBillSubProjectId] = useState("");
  const [billPoId, setBillPoId] = useState("");
  const [billItemId, setBillItemId] = useState("");
  const [billItemQty, setBillItemQty] = useState("1");
  const [billAmount, setBillAmount] = useState("");
  const [billIsInventory, setBillIsInventory] = useState(true);
  const [billDebitCode, setBillDebitCode] = useState("113201");
  const [billDebitAccountId, setBillDebitAccountId] = useState<string | undefined>(undefined);
  const [billCustomAccount, setBillCustomAccount] = useState<CustomAccountPayload | undefined>(undefined);
  const [billNotes, setBillNotes] = useState("");
  const [billCostCenterId, setBillCostCenterId] = useState("");
  const [payCostCenterId, setPayCostCenterId] = useState("");

  // Create Payment Voucher state
  const [payVendorId, setPayVendorId] = useState("");
  const [payBillId, setPayBillId] = useState("");
  const [payProjectId, setPayProjectId] = useState("");
  const [paySubProjectId, setPaySubProjectId] = useState("");
  const [payTreasuryId, setPayTreasuryId] = useState(treasuryAccounts[0]?.id || "t1");
  const [payAmount, setPayAmount] = useState("");
  const [payRef, setPayRef] = useState("");
  const [payNotes, setPayNotes] = useState("");
  const [payAttachmentIds, setPayAttachmentIds] = useState<string[]>([]);
  const payEditedFields = useRef<Set<string>>(new Set());

  const actorPayload = {
    userId: currentUser.id,
    userDisplay: `${currentUser.name} (${currentUser.role})`,
    userRole: currentUser.role,
  };

  const fetchProcurementBundle = useCallback(async () => {
    const params = new URLSearchParams();
    if (selectedProjectId && selectedProjectId !== "ALL") params.set("projectId", selectedProjectId);
    if (selectedSubProjectId && selectedSubProjectId !== "ALL") params.set("subProjectId", selectedSubProjectId);
    const qs = params.toString() ? `?${params.toString()}` : "";
    const [vRes, pRes, bRes, payRes] = await Promise.all([
      fetch("/api/procurement/vendors", { cache: "no-store" }),
      fetch(`/api/procurement/pos${qs}`, { cache: "no-store" }),
      fetch(`/api/procurement/bills${qs}`, { cache: "no-store" }),
      fetch("/api/procurement/payments", { cache: "no-store" }),
    ]);
    return {
      vd: vRes.ok ? ((await vRes.json()) as { vendors: VendorItem[] }) : null,
      pd: pRes.ok ? ((await pRes.json()) as { purchaseOrders: PurchaseOrderItem[] }) : null,
      bd: bRes.ok ? ((await bRes.json()) as { bills: VendorBillItem[] }) : null,
      pyd: payRes.ok ? ((await payRes.json()) as { payments: PaymentVoucherItem[] }) : null,
    };
  }, [selectedProjectId, selectedSubProjectId]);

  const applyProcurementBundle = useCallback(
    (bundle: {
      vd: { vendors: VendorItem[] } | null;
      pd: { purchaseOrders: PurchaseOrderItem[] } | null;
      bd: { bills: VendorBillItem[] } | null;
      pyd: { payments: PaymentVoucherItem[] } | null;
    }) => {
      if (bundle.vd) {
        const list = bundle.vd.vendors || [];
        setVendors(list);
        if (list[0]) {
          setPoVendorId((prev) => prev || list[0].id);
          setBillVendorId((prev) => prev || list[0].id);
          setPayVendorId((prev) => prev || list[0].id);
        }
      }
      if (bundle.pd) setPos(bundle.pd.purchaseOrders || []);
      if (bundle.bd) setBills(bundle.bd.bills || []);
      if (bundle.pyd) setPayments(bundle.pyd.payments || []);
    },
    [setPoVendorId, setBillVendorId, setPayVendorId]
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [bundle, catRes] = await Promise.all([
        fetchProcurementBundle(),
        fetch("/api/inventory/items?sectorType=COMMERCIAL", { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);
      applyProcurementBundle(bundle);
      if (catRes && Array.isArray((catRes as { items?: unknown[] }).items)) {
        setCatalogItems((catRes as { items: typeof catalogItems }).items);
      }
    } catch {
      onToast("تعذر تحميل بيانات المشتريات والموردين");
    } finally {
      setLoading(false);
    }
  }, [fetchProcurementBundle, applyProcurementBundle, onToast]);

  const [showArchivedVendors, setShowArchivedVendors] = useState(false);
  const [hideTestRecords, setHideTestRecords] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string>("");

  const handleRefreshAll = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([loadAll(), onRefreshState()]);
      setLastRefreshedAt(new Date().toISOString());
      onToast("✅ تم تحديث بيانات المشتريات والموردين بنجاح");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "تعذر تحديث بيانات المشتريات";
      onToast(msg);
    } finally {
      setRefreshing(false);
    }
  }, [loadAll, onRefreshState, onToast]);

  const handleArchiveVendor = useCallback(
    async (v: VendorItem) => {
      try {
        const res = await fetch("/api/system/lifecycle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entityType: "Vendor", id: v.id, action: "ARCHIVE" }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || data.error);
        onToast(data.message || "تمت أرشفة المورد بنجاح");
        await loadAll();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "تعذر أرشفة المورد";
        onToast(msg);
      }
    },
    [loadAll, onToast]
  );

  const handleRestoreVendor = useCallback(
    async (v: VendorItem) => {
      try {
        const res = await fetch("/api/system/lifecycle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entityType: "Vendor", id: v.id, action: "RESTORE" }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || data.error);
        onToast(data.message || "تمت استعادة المورد بنجاح");
        await loadAll();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "تعذر استعادة المورد";
        onToast(msg);
      }
    },
    [loadAll, onToast]
  );

  const handleDeleteVendor = useCallback(
    async (v: VendorItem, skipConfirm = false) => {
      if (
        !skipConfirm &&
        !(await confirmAction({
          title: "حذف أو أرشفة المورد",
          description: `هل أنت متأكد من حذف المورد (${v.nameAr})؟ في حال وجود حركات أو فواتير مرتبطة سيتم أرشفته آلياً حفاظاً على التاريخ المالي.`,
          confirmLabel: "حذف / أرشفة",
          cancelLabel: "إلغاء",
          tone: "danger",
        }))
      )
        return;
      try {
        const res = await fetch("/api/system/lifecycle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entityType: "Vendor", id: v.id, action: "SAFE_DELETE" }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || data.error);
        onToast(data.message || "تمت العملية بنجاح");
        await loadAll();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "تعذر حذف المورد";
        onToast(msg);
      }
    },
    [confirmAction, loadAll, onToast]
  );

  useEffect(() => {
    let active = true;
    fetchProcurementBundle()
      .then((bundle) => {
        if (!active) return;
        applyProcurementBundle(bundle);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setLoading(false);
        onToast("تعذر تحميل بيانات المشتريات والموردين");
      });
    return () => {
      active = false;
    };
  }, [fetchProcurementBundle, applyProcurementBundle, onToast]);

  async function handleCreateVendor(e: React.FormEvent) {
    e.preventDefault();
    if (!vNameAr.trim() || procSubmitting) return;
    const isEdit = Boolean(editingVendorId);
    const vFp = JSON.stringify({ isEdit, id: editingVendorId || "", n: vNameAr.trim(), p: vPhone.trim(), t: vTax.trim() });
    setProcSubmitting(true);
    try {
      const res = await fetch("/api/procurement/vendors", {
        method: isEdit ? "PATCH" : "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": getIntentIdempotencyKey(intentKeysRef.current, vFp, "vnd"),
        },
        body: JSON.stringify({
          ...(isEdit ? { id: editingVendorId } : {}),
          nameAr: vNameAr.trim(),
          nameEn: vNameEn.trim() || undefined,
          phone: vPhone.trim() || undefined,
          taxRegistration: vTax.trim() || undefined,
          costCenterId: vCostCenterId || undefined,
          actor: actorPayload,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        onToast(data.error || "تعذر حفظ بيانات المورد");
        return;
      }
      clearIntentIdempotencyKey(intentKeysRef.current, vFp);
      setEditingVendorId(null);
      setVNameAr("");
      setVNameEn("");
      setVPhone("");
      setVTax("");
      setVCostCenterId("");
      setDrawerKind(null);
      onToast(
        isEdit
          ? "✅ تم تحديث بيانات المورد وحسابه المرتبط"
          : "✅ تم إضافة المورد وربطه بحساب ذمم دائنة من المستوى الخامس (2111xx)"
      );
      await loadAll();
    } catch {
      onToast("⚠️ خطأ في الاتصال أثناء حفظ بيانات المورد");
    } finally {
      setProcSubmitting(false);
    }
  }

  async function handleCreatePo(e: React.FormEvent) {
    e.preventDefault();
    if (!poVendorId || !poDesc.trim()) {
      onToast("يرجى تعبئة بيانات المورد والبيان");
      return;
    }
    const isEdit = Boolean(editingPoId);

    // Non-blocking Duplicate Entry Warning
    if (!isEdit) {
      const isDuplicate = pos.some(
        (po) =>
          po.vendorId === poVendorId &&
          po.projectId === poProjectId &&
          po.items.some(
            (it) =>
              it.description.trim().toLowerCase() === poDesc.trim().toLowerCase() &&
              Math.abs(Number(it.unitPrice) - (Number(poUnitPrice) || 0)) < 0.01
          )
      );
      if (isDuplicate) {
        const proceed = await confirmAction({
          title: "تنبيه بوجود أمر شراء مماثل",
          description:
            "تم العثور على أمر شراء سابق لنفس المورد بنفس الصنف والسعر.\n\nهل ترغب في المتابعة وتأكيد إصدار أمر الشراء؟",
          confirmLabel: "متابعة وإصدار",
          cancelLabel: "إلغاء",
          tone: "warning",
        });
        if (!proceed) return;
      }
    }

    const poFp = JSON.stringify({ isEdit, id: editingPoId || "", v: poVendorId, p: poProjectId, d: poDate, desc: poDesc.trim(), q: Number(poQty) || 1, u: Number(poUnitPrice) || 0, c: poCurrency });
    setProcSubmitting(true);
    try {
      const res = await fetch("/api/procurement/pos", {
        method: isEdit ? "PATCH" : "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": getIntentIdempotencyKey(intentKeysRef.current, poFp, "po"),
        },
        body: JSON.stringify({
          ...(isEdit ? { id: editingPoId } : {}),
          vendorId: poVendorId,
          projectId: poProjectId || undefined,
          subProjectId: poSubProjectId || (isEdit ? null : undefined),
          date: poDate,
          currency: poCurrency,
          notes: poNotes.trim() || (isEdit ? null : undefined),
          actor: actorPayload,
          items: [
            {
              ...(poItemId ? { itemId: poItemId } : {}),
              description: poDesc.trim(),
              unit: poUnit.trim() || "وحدة",
              quantity: Number(poQty) || 1,
              unitPrice: Number(poUnitPrice) || 0,
            },
          ],
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        onToast(data.error || (isEdit ? "تعذر تعديل أمر الشراء" : "تعذر إنشاء أمر الشراء"));
        return;
      }
      clearIntentIdempotencyKey(intentKeysRef.current, poFp);
      setEditingPoId(null);
      setPoItemId("");
      setPoCatalogQuery("");
      setPoDesc("");
      setPoNotes("");
      setDrawerKind(null);
      onToast(isEdit ? "✅ تم حفظ تعديلات أمر الشراء (PO)" : "✅ تم إصدار أمر الشراء (PO) بنجاح");
      await loadAll();
    } catch {
      onToast("⚠️ خطأ في الاتصال أثناء حفظ أمر الشراء");
    } finally {
      setProcSubmitting(false);
    }
  }

  async function handleReceiveGrn(po: PurchaseOrderItem) {
    if (grnBusyPoId) return;
    const isCustomOpen = activeGrnPoId === po.id;
    const grnFp = `grn:${po.id}:${isCustomOpen ? grnReceivedTotalQty.trim() : "full"}:${grnDeliveryNoteRef.trim()}`;
    setGrnBusyPoId(po.id);
    try {
      const res = await fetch("/api/procurement/pos", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": getIntentIdempotencyKey(intentKeysRef.current, grnFp, "grn"),
        },
        body: JSON.stringify({
          action: "CREATE_GRN",
          purchaseOrderId: po.id,
          receivedTotal: po.grandTotal,
          ...(isCustomOpen
            ? {
              receivedTotalQty: grnReceivedTotalQty.trim() ? Number(grnReceivedTotalQty) : undefined,
              deliveryNoteRef: grnDeliveryNoteRef.trim() || undefined,
              shipmentRef: grnShipmentRef.trim() || undefined,
              palletCount: grnPalletCount.trim() ? Number(grnPalletCount) : undefined,
              cartonCount: grnCartonCount.trim() ? Number(grnCartonCount) : undefined,
              whZone: grnWhZone.trim() || undefined,
              zoneLocation: grnZoneLocation.trim() || undefined,
              zoneBin: grnZoneBin.trim() || undefined,
              warehouseNotes: grnWarehouseNotes.trim() || undefined,
            }
            : {
              warehouseNotes: `استلام مخزني مطابق لأمر الشراء ${po.poNumber}`,
            }),
        }),
      });
      if (!res.ok) {
        onToast("تعذر تسجيل إشعار الاستلام المخزني");
        return;
      }
      clearIntentIdempotencyKey(intentKeysRef.current, grnFp);
      setActiveGrnPoId(null);
      setGrnReceivedTotalQty("");
      setGrnDeliveryNoteRef("");
      setGrnShipmentRef("");
      setGrnPalletCount("");
      setGrnCartonCount("");
      setGrnWhZone("");
      setGrnZoneLocation("");
      setGrnZoneBin("");
      setGrnWarehouseNotes("");
      onToast(`✅ تم إصدار محضر استلام مخزني (GRN) لأمر الشراء ${po.poNumber}`);
      await loadAll();
    } catch {
      onToast("⚠️ خطأ في الاتصال أثناء تسجيل إشعار الاستلام المخزني");
    } finally {
      setGrnBusyPoId(null);
    }
  }

  async function handleCreateBill(e: React.FormEvent) {
    e.preventDefault();
    const numericAmt = Number(billAmount) || 0;
    if (!billVendorId || numericAmt <= 0) {
      onToast("يرجى تحديد المورد ومبلغ الفاتورة");
      return;
    }
    const isEdit = Boolean(editingBillId);

    // Non-blocking Duplicate Entry Warning
    if (!isEdit) {
      const isDuplicate = bills.some(
        (b) =>
          b.vendorId === billVendorId &&
          b.projectId === billProjectId &&
          Math.abs(Number(b.totalAmount) - numericAmt) < 0.01
      );
      if (isDuplicate) {
        const proceed = await confirmAction({
          title: "تنبيه بوجود فاتورة مورد مماثلة",
          description: `تم العثور على فاتورة سابقة لنفس المورد بنفس المبلغ (${numericAmt.toLocaleString()} ريال).\n\nهل ترغب في المتابعة وتأكيد إصدار الفاتورة؟`,
          confirmLabel: "متابعة وإصدار",
          cancelLabel: "إلغاء",
          tone: "warning",
        });
        if (!proceed) return;
      }
    }

    const billFp = JSON.stringify({ isEdit, id: editingBillId || "", v: billVendorId, po: billPoId, d: billDate, amt: numericAmt, n: billNotes.trim() });
    setProcSubmitting(true);
    try {
      const res = await fetch("/api/procurement/bills", {
        method: isEdit ? "PATCH" : "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": getIntentIdempotencyKey(intentKeysRef.current, billFp, "bill"),
        },
        body: JSON.stringify(
          isEdit
            ? {
              id: editingBillId,
              projectId: billProjectId,
              subProjectId: billSubProjectId || null,
              date: billDate,
              totalAmount: numericAmt,
              notes: billNotes.trim() || null,
              actor: actorPayload,
            }
            : {
              vendorId: billVendorId,
              projectId: billProjectId || undefined,
              subProjectId: billSubProjectId || undefined,
              purchaseOrderId: billPoId || undefined,
              date: billDate,
              totalAmount: numericAmt,
              isInventory: billIsInventory,
              ...(billItemId
                ? {
                  items: [
                    {
                      itemId: billItemId,
                      description:
                        catalogItems.find((c) => c.id === billItemId)?.nameAr || "بضاعة مخزنية",
                      quantity: Math.max(1, Number(billItemQty) || 1),
                      unitPrice: numericAmt / Math.max(1, Number(billItemQty) || 1),
                    },
                  ],
                }
                : {}),
              debitAccountCode: billDebitCode || undefined,
              debitAccountId: billDebitAccountId || undefined,
              customAccount: billCustomAccount || undefined,
              notes: billNotes.trim() || undefined,
              costCenterId: billCostCenterId || undefined,
              actor: actorPayload,
            }
        ),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        onToast(data.error || (isEdit ? "تعذر تعديل فاتورة المورد" : "تعذر ترحيل فاتورة المورد"));
        return;
      }
      clearIntentIdempotencyKey(intentKeysRef.current, billFp);
      setEditingBillId(null);
      setBillAmount("");
      setBillNotes("");
      setDrawerKind(null);
      onToast(
        isEdit
          ? "✅ تم تعديل فاتورة المورد وعكس وإعادة ترحيل القيد المحاسبي"
          : "✅ تم ترحيل فاتورة المورد وتوليد قيد اليومية المزدوج تلقائياً"
      );
      await Promise.all([loadAll(), onRefreshState()]);
    } catch {
      onToast("⚠️ خطأ في الاتصال أثناء ترحيل فاتورة المورد");
    } finally {
      setProcSubmitting(false);
    }
  }

  async function processPaymentProof(file: File) {
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("scope", "PAYMENT_VOUCHER");
      const res = await fetch("/api/payments/attachments", { method: "POST", body: form });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        attachment?: { id: string };
        ocr?: { text?: string; fields?: PaymentFieldSuggestions };
      };
      return { attachmentId: data.attachment?.id, text: data.ocr?.text, fields: data.ocr?.fields };
    } catch {
      return null;
    }
  }

  function applyPaymentOcr(fields: PaymentFieldSuggestions) {
    const { values } = applySuggestionsToForm(
      { amount: payAmount, reference: payRef, date: payDate, notes: payNotes },
      payEditedFields.current,
      { ...fields, ...(fields.sender ? { sender: `المحوّل: ${fields.sender}` } : {}) },
      { amount: "amount", reference: "reference", date: "date", sender: "notes" }
    );
    setPayAmount(values.amount);
    setPayRef(values.reference);
    setPayDate(values.date);
    setPayNotes(values.notes);
  }

  async function handleCreatePayment(e: React.FormEvent) {
    e.preventDefault();
    const amt = Number(payAmount) || 0;
    if (!payVendorId || !payTreasuryId || amt <= 0) {
      onToast("يرجى تحديد المورد والخزينة والمبلغ");
      return;
    }
    const isEdit = Boolean(editingPaymentId);

    // Non-blocking Duplicate Entry Warning
    if (!isEdit) {
      const isDuplicate = payments.some(
        (p) =>
          p.vendorId === payVendorId &&
          Math.abs(Number(p.amount) - amt) < 0.01 &&
          (payBillId ? p.billId === payBillId : true)
      );
      if (isDuplicate) {
        const proceed = await confirmAction({
          title: "تنبيه بوجود سند صرف مماثل",
          description: `تم العثور على سند صرف سابق لنفس المورد بنفس المبلغ (${amt.toLocaleString()} ريال).\n\nهل ترغب في المتابعة وتأكيد إصدار السند؟`,
          confirmLabel: "متابعة وإصدار",
          cancelLabel: "إلغاء",
          tone: "warning",
        });
        if (!proceed) return;
      }
    }

    const payFp = JSON.stringify({ isEdit, id: editingPaymentId || "", v: payVendorId, b: payBillId, t: payTreasuryId, d: payDate, amt, r: payRef.trim() });
    setProcSubmitting(true);
    try {
      const res = await fetch("/api/procurement/payments", {
        method: isEdit ? "PATCH" : "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": getIntentIdempotencyKey(intentKeysRef.current, payFp, "pay"),
        },
        body: JSON.stringify(
          isEdit
            ? {
              id: editingPaymentId,
              treasuryId: payTreasuryId,
              date: payDate,
              amount: amt,
              projectId: payProjectId || null,
              subProjectId: paySubProjectId || null,
              referenceNumber: payRef.trim() || null,
              notes: payNotes.trim() || null,
              actor: actorPayload,
            }
            : {
              vendorId: payVendorId,
              billId: payBillId || undefined,
              projectId: payProjectId || undefined,
              subProjectId: paySubProjectId || undefined,
              treasuryId: payTreasuryId,
              date: payDate,
              amount: amt,
              referenceNumber: payRef.trim() || undefined,
              notes: payNotes.trim() || undefined,
              costCenterId: payCostCenterId || undefined,
              actor: actorPayload,
            }
        ),
      });
      const data = (await res.json()) as { error?: string; payment?: { id?: string } };
      if (!res.ok) {
        onToast(data.error || (isEdit ? "تعذر تعديل سند الصرف" : "تعذر إصدار سند الصرف"));
        return;
      }
      clearIntentIdempotencyKey(intentKeysRef.current, payFp);
      const savedPaymentId = isEdit ? editingPaymentId : data.payment?.id;
      if (savedPaymentId && payAttachmentIds.length > 0) {
        await fetch("/api/payments/attachments", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scope: "PAYMENT_VOUCHER", ownerId: savedPaymentId, ids: payAttachmentIds, actor: actorPayload }),
        }).catch(() => null);
      }
      setPayAttachmentIds([]);
      payEditedFields.current = new Set();
      setEditingPaymentId(null);
      setPayAmount("");
      setPayRef("");
      setPayNotes("");
      setDrawerKind(null);
      onToast(
        isEdit
          ? "✅ تم تعديل سند الصرف وتحديث الخزينة والقيد المحاسبي"
          : "✅ تم إصدار سند صرف المورد وتخفيض رصيد الخزينة وترحيل القيد المزدوج"
      );
      await Promise.all([loadAll(), onRefreshState()]);
    } catch {
      onToast("⚠️ خطأ في الاتصال أثناء إصدار سند الصرف");
    } finally {
      setProcSubmitting(false);
    }
  }

  function printPaymentVoucher(p: PaymentVoucherItem) {
    onOpenVoucher({
      kind: "vendor_payment",
      title: `سند صرف لمورد — رقم السند: ${p.voucherNumber}`,
      subtitle: "وحدة المشتريات والمدفوعات - النظام المحاسبي الموحد",
      voucherNo: p.voucherNumber,
      date: p.date.slice(0, 10),
      partyLabel: "اسم المورد",
      partyName: p.vendor.nameAr,
      phone: p.vendor.phone,
      projectHarvest: p.bill ? `فاتورة ${p.bill.billNumber}` : "دفعة على الحساب",
      detailLineLabel: "المرجع المصرفي / الملاحظات",
      detailLineValue: [p.referenceNumber, p.notes].filter(Boolean).join(" — ") || "سداد مستحقات مورد",
      treasuryName: p.treasury.nameAr,
      singleAmountYER: p.amount,
      notes: p.notes || undefined,
      qrPayload: `PV:${p.voucherNumber}|VND:${p.vendor.code}|AMT:${p.amount}|DATE:${p.date.slice(0, 10)}`,
      whatsappText: `النظام المحاسبي الموحد (UAS)\nسند صرف مورد رقم: ${p.voucherNumber}\nالمورد: ${p.vendor.nameAr}\nالمبلغ: ${fmtNum(p.amount)} ${p.currency}\nالخزينة/البنك: ${p.treasury.nameAr}\nالتاريخ: ${p.date.slice(0, 10)}`,
    });
  }

  async function handleDeleteBill(bill: VendorBillItem, skipConfirm = false) {
    if (Number(bill.paidAmount) > 0 || (bill.paymentCount ?? 0) > 0) {
      onToast("⚠️ لا يمكن حذف فاتورة تم سدادها أو سداد جزء منها. يرجى إلغاء سندات الصرف المرتبطة أولاً.");
      return;
    }
    if (!skipConfirm) {
      const confirmed = await confirmAction({
        title: "حذف فاتورة المورد",
        description: `هل أنت متأكد من حذف فاتورة المورد (${bill.billNumber}) بمبلغ ${Number(bill.totalAmount).toLocaleString()} ${bill.currency}؟ سيتم إلغاء القيد المحاسبي المرتبط بها.`,
        confirmLabel: "حذف الفاتورة",
        cancelLabel: "إلغاء",
        tone: "danger",
      });
      if (!confirmed) return;
    }

    try {
      const res = await fetch(`/api/procurement/bills?id=${encodeURIComponent(bill.id)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: bill.id, actor: actorPayload }),
      });
      const data = (await res.json()) as { error?: string; success?: boolean };
      if (!res.ok || data.error) {
        onToast(data.error || "تعذر حذف فاتورة المورد");
        return;
      }
      onToast(`✅ تم حذف الفاتورة ${bill.billNumber} بنجاح`);
      await Promise.all([loadAll(), onRefreshState()]);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "تعذر حذف الفاتورة";
      onToast(msg);
    }
  }

  async function handleDeletePayment(payment: PaymentVoucherItem, skipConfirm = false) {
    if (!skipConfirm) {
      const confirmed = await confirmAction({
        title: "حذف سند الصرف",
        description: `هل أنت متأكد من حذف سند الصرف (${payment.voucherNumber}) بمبلغ ${Number(payment.amount).toLocaleString()} ${payment.currency}؟ سيتم إعادة رصيد الفاتورة المرتبطة وعكس القيد المحاسبي.`,
        confirmLabel: "حذف السند",
        cancelLabel: "إلغاء",
        tone: "danger",
      });
      if (!confirmed) return;
    }

    try {
      const res = await fetch(`/api/procurement/payments?id=${encodeURIComponent(payment.id)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: payment.id, actor: actorPayload }),
      });
      const data = (await res.json()) as { error?: string; success?: boolean };
      if (!res.ok || data.error) {
        onToast(data.error || "تعذر حذف سند الصرف");
        return;
      }
      onToast(`✅ تم حذف سند الصرف ${payment.voucherNumber} بنجاح`);
      await Promise.all([loadAll(), onRefreshState()]);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "تعذر حذف سند الصرف";
      onToast(msg);
    }
  }

  // Commercial-first: preserve projectId/subProjectId state silently for backward compatibility without surfacing project selectors
  const { visible: visiblePos, hiddenCount: hiddenTestPos } = filterOutSyntheticTestRecords(pos, hideTestRecords);
  const { visible: visibleBills, hiddenCount: hiddenTestBills } = filterOutSyntheticTestRecords(bills, hideTestRecords);
  const { visible: visiblePayments, hiddenCount: hiddenTestPayments } = filterOutSyntheticTestRecords(payments, hideTestRecords);
  const { visible: visibleVendorsAll, hiddenCount: hiddenTestVendors } = filterOutSyntheticTestRecords(vendors, hideTestRecords);
  const totalSyntheticCount =
    hiddenTestPos + hiddenTestBills + hiddenTestPayments + hiddenTestVendors;

  return (
    <section className="space-y-5">
      <div className="card-surface rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl accent-bg flex items-center justify-center shrink-0">
              <ShoppingCart className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-extrabold">
                إدارة المشتريات والموردين والمطابقة الثلاثية
              </h2>
              <p className="text-xs text-slate-500">
                أوامر الشراء والاستلام المخزني وفواتير الموردين وسندات الصرف مع الترحيل الآلي إلى ذمم الموردين.
              </p>
              {lastRefreshedAt && (
                <div className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold mt-0.5">
                  {formatRefreshTimestamp(lastRefreshedAt)}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs w-full md:w-auto">
            <a
              href="https://market.trading-ye.online/?mode=b2b"
              target="_blank"
              rel="noopener noreferrer"
              data-testid="procurement-b2b-marketplace-link"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm transition shrink-0"
            >
              <ShoppingCart className="w-3.5 h-3.5" />
              <span>الشراء من تجار المنصة (B2B)</span>
            </a>
            {/* Mobile / Narrow Viewport Procurement Sub-Tab Dropdown */}
            <div className="md:hidden flex-1 min-w-[200px]">
              <select id={`${formUid}-f24`} name="procurement-subtab-select"
                data-testid="procurement-subtab-select"
                aria-label="أقسام المشتريات"
                value={subTab}
                onChange={(e) => selectSubTab(e.target.value as "pos" | "bills" | "payments" | "vendors")}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-extrabold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              >
                <option value="pos">{`أوامر الشراء والاستلام (${visiblePos.length})`}</option>
                <option value="bills">{`فواتير الموردين (${visibleBills.length})`}</option>
                <option value="payments">{`سندات الصرف (${visiblePayments.length})`}</option>
                <option value="vendors">{`دليل الموردين (${visibleVendorsAll.length})`}</option>
              </select>
            </div>

            <div className="hidden md:flex flex-wrap items-center gap-1.5">
              {[
                { id: "pos" as const, label: `أوامر الشراء والاستلام (${visiblePos.length})`, Icon: ClipboardCheck },
                { id: "bills" as const, label: `فواتير الموردين (${visibleBills.length})`, Icon: FileText },
                { id: "payments" as const, label: `سندات الصرف (${visiblePayments.length})`, Icon: Wallet },
                { id: "vendors" as const, label: `دليل الموردين (${visibleVendorsAll.length})`, Icon: Store },
              ].map(({ id, label, Icon }) => (
                <button
                  key={id}
                  onClick={() => selectSubTab(id)}
                  className={`px-3 py-2 rounded-xl font-bold flex items-center gap-1.5 ${subTab === id ? "accent-bg" : "border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                    }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void handleRefreshAll()}
              disabled={refreshing || loading}
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
              title="تحديث سجلات المشتريات والموردين من الخادم"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing || loading ? "animate-spin" : ""}`} />
              <span>تحديث</span>
            </button>

            <ActionOverflowMenu
              testId="procurement-toolbar-overflow"
              label="خيارات المشتريات"
              size="sm"
              items={[
                {
                  id: "toggle-test-records",
                  label: hideTestRecords
                    ? `إظهار السجلات التجريبية (${totalSyntheticCount})`
                    : `إخفاء السجلات التجريبية (${totalSyntheticCount})`,
                  hidden: totalSyntheticCount === 0,
                  onClick: () => setHideTestRecords((prev) => !prev),
                },
                {
                  id: "toggle-archived-vendors",
                  label: showArchivedVendors ? "إخفاء الموردين المؤرشفين" : "إظهار الموردين المؤرشفين",
                  onClick: () => {
                    selectSubTab("vendors");
                    setShowArchivedVendors((prev) => !prev);
                  },
                },
                {
                  id: "refresh-proc",
                  label: "إعادة تحميل شاملة",
                  icon: <RefreshCw className="w-3.5 h-3.5" />,
                  onClick: () => void handleRefreshAll(),
                },
              ]}
            />

            {!readOnly && (
              <button
                type="button"
                onClick={() => {
                  if (subTab === "pos") {
                    setEditingPoId(null);
                    setPoDate(new Date().toISOString().slice(0, 10));
                    setPoDesc("");
                    setPoNotes("");
                    setDrawerKind("po");
                  } else if (subTab === "bills") {
                    setEditingBillId(null);
                    setBillDate(new Date().toISOString().slice(0, 10));
                    setBillAmount("");
                    setBillNotes("");
                    setDrawerKind("bill");
                  } else if (subTab === "payments") {
                    setEditingPaymentId(null);
                    setPayDate(new Date().toISOString().slice(0, 10));
                    setPayAmount("");
                    setPayRef("");
                    setPayNotes("");
                    setDrawerKind("payment");
                  } else {
                    setEditingVendorId(null);
                    setVNameAr("");
                    setVNameEn("");
                    setVPhone("");
                    setVTax("");
                    setDrawerKind("vendor");
                  }
                }}
                disabled={(subTab === "payments" || subTab === "bills") && !canApprove}
                title={
                  (subTab === "payments" || subTab === "bills") && !canApprove
                    ? "يتطلب صلاحية اعتماد مالي"
                    : undefined
                }
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-extrabold flex items-center gap-1.5 shadow-sm"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>
                  {subTab === "pos"
                    ? "أمر شراء جديد"
                    : subTab === "bills"
                      ? "فاتورة مورد"
                      : subTab === "payments"
                        ? "سند صرف جديد"
                        : "مورد جديد"}
                </span>
              </button>
            )}
          </div>
        </div>

        {loading && <div className="py-6 text-center text-xs text-slate-500">جاري تحميل سجلات المشتريات...</div>}

        {/* SUB-TAB 1: PURCHASE ORDERS & GRN */}
        {subTab === "pos" && (
          <div className="space-y-3">
            {pos.length === 0 ? (
              <EmptyState
                title="لا توجد أوامر شراء مسجلة"
                description="ابدأ بإصدار أمر شراء جديد للموردين ومتابعة الاستلام المخزني (GRN)."
                actionLabel={!readOnly ? "إنشاء أمر شراء (PO)" : undefined}
                onAction={!readOnly ? () => setDrawerKind("po") : undefined}
              />
            ) : (
              <div className="space-y-3">
                {pos.map((po) => (
                  <div
                    key={po.id}
                    className="p-4 rounded-2xl border border-slate-200 dark:border-slate-700 text-xs space-y-2 hover:bg-slate-50/50 dark:hover:bg-slate-800/30 transition"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-extrabold px-2.5 py-1 rounded-lg accent-badge">
                          {po.poNumber}
                        </span>
                        <span className="font-bold text-sm">{po.vendor.nameAr}</span>
                        <span className="text-slate-500">({po.project.nameAr})</span>
                        {po.subProject && (
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                            {po.subProject.code ? `${po.subProject.code} • ${po.subProject.nameAr}` : po.subProject.nameAr}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-extrabold text-sm text-emerald-600 tabular-nums">
                          {fmtNum(po.grandTotal)} {po.currency}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 font-bold">
                          {po.status}
                        </span>
                      </div>
                    </div>
                    <div className="text-slate-500">
                      {po.items
                        .map((it) => `${it.description} (${it.quantity} ${it.unit} × ${fmtNum(it.unitPrice)})`)
                        .join(" • ")}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                      <div className="flex flex-wrap items-center gap-2">
                        {po.threeWayMatch.hasGrn ? (
                          <>
                            <span
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-bold ${po.threeWayMatch.matched
                                ? "bg-emerald-50 text-emerald-700"
                                : "bg-amber-50 text-amber-800"
                                }`}
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>
                                تم الاستلام ({po.goodsReceipts.map((g) => g.grnNumber).join(", ")})
                                {po.threeWayMatch.qtyVariance !== undefined &&
                                  Math.abs(po.threeWayMatch.qtyVariance) > 0.0001
                                  ? ` • فرق الكمية: ${po.threeWayMatch.qtyVariance > 0
                                    ? `+${po.threeWayMatch.qtyVariance}`
                                    : po.threeWayMatch.qtyVariance
                                  }`
                                  : " • مطابق ثلاثياً"}
                              </span>
                            </span>
                            {po.goodsReceipts
                              .filter((g) => g.locationPath || g.shipmentRef)
                              .map((g) => (
                                <span
                                  key={g.id}
                                  className="px-2 py-0.5 rounded bg-sky-50 text-sky-700 text-[10px] font-bold"
                                >
                                  {g.shipmentRef ? `شحنة: ${g.shipmentRef}` : ""}
                                  {g.shipmentRef && g.locationPath ? " • " : ""}
                                  {g.locationPath || ""}
                                </span>
                              ))}
                          </>
                        ) : (
                          <span className="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-700 font-bold">
                            بانتظار الاستلام المخزني (GRN)
                          </span>
                        )}
                      </div>
                      {!readOnly && (
                        <div className="flex flex-wrap gap-2">
                          {canEditRecords && (
                            <button
                              type="button"
                              onClick={() => {
                                const firstItem = po.items[0];
                                setEditingPoId(po.id);
                                setPoVendorId(po.vendorId);
                                setPoProjectId(po.projectId);
                                setPoSubProjectId(po.subProject?.id || "");
                                setPoDate(po.date.slice(0, 10));
                                setPoDesc(firstItem?.description || "");
                                setPoUnit(firstItem?.unit || "وحدة");
                                setPoQty(String(firstItem?.quantity ?? 1));
                                setPoUnitPrice(String(firstItem?.unitPrice ?? po.grandTotal));
                                setPoCurrency(po.currency);
                                setPoNotes(po.notes || "");
                                setDrawerKind("po");
                              }}
                              className="px-2.5 py-1.5 rounded-xl border border-indigo-300 text-indigo-700 hover:bg-indigo-50 font-bold inline-flex items-center gap-1"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              <span>تعديل</span>
                            </button>
                          )}
                          {!po.threeWayMatch.hasGrn && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  const orderedSum = po.items.reduce((s, it) => s + Number(it.quantity), 0);
                                  if (activeGrnPoId === po.id) {
                                    setActiveGrnPoId(null);
                                  } else {
                                    setActiveGrnPoId(po.id);
                                    setGrnReceivedTotalQty(orderedSum > 0 ? String(orderedSum) : "");
                                  }
                                }}
                                className="px-2.5 py-1.5 rounded-xl border border-sky-300 text-sky-700 hover:bg-sky-50 font-bold"
                              >
                                {activeGrnPoId === po.id ? "إغلاق نموذج الشحنة" : "تخصيص الاستلام والموقع"}
                              </button>
                              <button
                                disabled={grnBusyPoId === po.id}
                                onClick={() => handleReceiveGrn(po)}
                                className="px-3 py-1.5 rounded-xl bg-indigo-50 text-indigo-700 hover:bg-indigo-100 font-bold flex items-center gap-1 disabled:opacity-50"
                              >
                                <PackageCheck className="w-3.5 h-3.5" />
                                <span>إصدار إشعار استلام (GRN)</span>
                              </button>
                            </>
                          )}
                          {canApprove && (
                            <button
                              onClick={() => {
                                setEditingBillId(null);
                                setBillDate(new Date().toISOString().slice(0, 10));
                                setBillVendorId(po.vendorId);
                                setBillProjectId(po.projectId);
                                setBillSubProjectId(po.subProject?.id || "");
                                setBillPoId(po.id);
                                setBillAmount(String(po.grandTotal));
                                selectSubTab("bills");
                                setDrawerKind("bill");
                              }}
                              className="px-3 py-1.5 rounded-xl accent-bg font-bold"
                            >
                              تحويل لفاتورة مورد ←
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    {activeGrnPoId === po.id && !po.threeWayMatch.hasGrn && (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                        <input
                          id={`${formUid}-grn-qty-${po.id}`}
                          name="grnReceivedTotalQty"
                          aria-label="الكمية المستلمة فعلياً"
                          type="number"
                          step="any"
                          min="0"
                          value={grnReceivedTotalQty}
                          onChange={(e) => setGrnReceivedTotalQty(e.target.value)}
                          placeholder="الكمية المستلمة فعلياً"
                          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1 text-[11px] font-mono"
                        />
                        <input
                          id={`${formUid}-grn-dn-${po.id}`}
                          name="grnDeliveryNoteRef"
                          aria-label="رقم سند التسليم"
                          type="text"
                          value={grnDeliveryNoteRef}
                          onChange={(e) => setGrnDeliveryNoteRef(e.target.value)}
                          placeholder="سند التسليم (DN)"
                          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1 text-[11px]"
                        />
                        <input
                          id={`${formUid}-grn-ship-${po.id}`}
                          name="grnShipmentRef"
                          aria-label="مرجع الشحنة"
                          type="text"
                          value={grnShipmentRef}
                          onChange={(e) => setGrnShipmentRef(e.target.value)}
                          placeholder="مرجع الشحنة"
                          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1 text-[11px]"
                        />
                        <input
                          id={`${formUid}-grn-zone-${po.id}`}
                          name="grnWhZone"
                          aria-label="المنطقة المخزنية"
                          type="text"
                          value={grnWhZone}
                          onChange={(e) => setGrnWhZone(e.target.value)}
                          placeholder="المنطقة (Zone)"
                          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1 text-[11px]"
                        />
                        <input
                          id={`${formUid}-grn-loc-${po.id}`}
                          name="grnZoneLocation"
                          aria-label="الموقع / الرف"
                          type="text"
                          value={grnZoneLocation}
                          onChange={(e) => setGrnZoneLocation(e.target.value)}
                          placeholder="الموقع / الرف"
                          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1 text-[11px]"
                        />
                        <input
                          id={`${formUid}-grn-bin-${po.id}`}
                          name="grnZoneBin"
                          aria-label="الخانة"
                          type="text"
                          value={grnZoneBin}
                          onChange={(e) => setGrnZoneBin(e.target.value)}
                          placeholder="الخانة (Bin)"
                          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1 text-[11px]"
                        />
                        <input
                          id={`${formUid}-grn-pal-${po.id}`}
                          name="grnPalletCount"
                          aria-label="عدد الطبليات"
                          type="number"
                          min="0"
                          value={grnPalletCount}
                          onChange={(e) => setGrnPalletCount(e.target.value)}
                          placeholder="طبليات"
                          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1 text-[11px]"
                        />
                        <input
                          id={`${formUid}-grn-ctn-${po.id}`}
                          name="grnCartonCount"
                          aria-label="عدد الكراتين"
                          type="number"
                          min="0"
                          value={grnCartonCount}
                          onChange={(e) => setGrnCartonCount(e.target.value)}
                          placeholder="كراتين"
                          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1 text-[11px]"
                        />
                        <input
                          id={`${formUid}-grn-notes-${po.id}`}
                          name="grnWarehouseNotes"
                          aria-label="ملاحظات المستودع عند الاستلام"
                          type="text"
                          value={grnWarehouseNotes}
                          onChange={(e) => setGrnWarehouseNotes(e.target.value)}
                          placeholder="ملاحظات المستودع والفحص..."
                          className="col-span-2 sm:col-span-4 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1 text-[11px]"
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* SUB-TAB 2: VENDOR BILLS */}
        {subTab === "bills" && (
          <div className="space-y-3">
            {bills.length === 0 ? (
              <EmptyState
                title="لا توجد فواتير موردين"
                description="يمكنك إثبات فاتورة مورد مباشرة أو تحويل أمر شراء مستلم إلى فاتورة مرحلة لـ GL."
                actionLabel={!readOnly && canApprove ? "إثبات فاتورة مورد" : undefined}
                onAction={!readOnly && canApprove ? () => setDrawerKind("bill") : undefined}
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right border-collapse">
                  <thead>
                    <tr className="border-b text-slate-500">
                      <th className="py-2.5 px-2">رقم الفاتورة</th>
                      <th className="py-2.5 px-2">المورد</th>
                      <th className="py-2.5 px-2">المطابقة الثلاثية</th>
                      <th className="py-2.5 px-2">الإجمالي</th>
                      <th className="py-2.5 px-2">المتبقي</th>
                      <th className="py-2.5 px-2">إجراء</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {bills.map((b) => (
                      <tr key={b.id}>
                        <td className="py-2.5 px-2 font-mono font-bold">{b.billNumber}</td>
                        <td className="py-2.5 px-2 font-semibold">{b.vendor.nameAr}</td>
                        <td className="py-2.5 px-2">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${b.threeWayStatus === "MATCHED"
                              ? "bg-emerald-100 text-emerald-800"
                              : b.threeWayStatus === "VARIANCE_DETECTED"
                                ? "bg-rose-100 text-rose-800"
                                : "bg-slate-100 text-slate-700"
                              }`}
                          >
                            {b.threeWayStatus}
                          </span>
                        </td>
                        <td className="py-2.5 px-2 font-bold tabular-nums">{fmtNum(b.totalAmount)}</td>
                        <td className="py-2.5 px-2 font-extrabold text-rose-600 tabular-nums">
                          {fmtNum(b.balanceDue)}
                        </td>
                        <td className="py-2.5 px-2">
                          <div className="flex items-center gap-2">
                            {b.balanceDue > 0 && !readOnly && canApprove && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingPaymentId(null);
                                  setPayDate(new Date().toISOString().slice(0, 10));
                                  setPayVendorId(b.vendorId);
                                  setPayBillId(b.id);
                                  setPayProjectId(b.projectId);
                                  setPaySubProjectId(b.subProjectId || b.subProject?.id || "");
                                  setPayAmount(String(b.balanceDue));
                                  selectSubTab("payments");
                                  setDrawerKind("payment");
                                }}
                                className="px-2.5 py-1 rounded-lg accent-bg font-bold"
                              >
                                سداد
                              </button>
                            )}
                            {!readOnly && canEditRecords && (
                              <ActionOverflowMenu
                                size="xs"
                                align="end"
                                label="خيارات الفاتورة"
                                items={[
                                  {
                                    id: "edit-bill",
                                    label: "تعديل الفاتورة",
                                    icon: <Edit3 className="w-3.5 h-3.5" />,
                                    hidden: !canApprove || b.status === "VOIDED",
                                    onClick: () => {
                                      setEditingBillId(b.id);
                                      setBillVendorId(b.vendorId);
                                      setBillProjectId(b.projectId);
                                      setBillSubProjectId(b.subProjectId || b.subProject?.id || "");
                                      setBillPoId("");
                                      setBillDate(b.date.slice(0, 10));
                                      setBillAmount(String(b.totalAmount));
                                      setBillIsInventory(b.isInventory);
                                      setBillNotes(b.notes || "");
                                      setDrawerKind("bill");
                                    },
                                  },
                                  {
                                    id: "delete-bill",
                                    label: "حذف الفاتورة",
                                    icon: <Trash2 className="w-3.5 h-3.5" />,
                                    tone: "danger",
                                    confirmTitle: "حذف فاتورة المورد",
                                    confirmMessage: `هل أنت متأكد من حذف فاتورة المورد (${b.billNumber}) بمبلغ ${fmtNum(b.totalAmount)} ${b.currency}؟ سيتم إلغاء القيد المحاسبي المرتبط بها.`,
                                    onClick: () => handleDeleteBill(b, true),
                                  },
                                ]}
                              />
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* SUB-TAB 3: PAYMENT VOUCHERS */}
        {subTab === "payments" && (
          <div className="space-y-3">
            {payments.length === 0 ? (
              <EmptyState
                title="لا توجد سندات صرف للموردين"
                description="يتم خصم سندات الصرف آلياً من الخزينة أو البنك وتوليد القيد المحاسبي."
                actionLabel={!readOnly && canApprove ? "إصدار سند صرف لمورد" : undefined}
                onAction={!readOnly && canApprove ? () => setDrawerKind("payment") : undefined}
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right border-collapse">
                  <thead>
                    <tr className="border-b text-slate-500">
                      <th className="py-2.5 px-2">رقم السند</th>
                      <th className="py-2.5 px-2">المورد</th>
                      <th className="py-2.5 px-2">الخزينة / البنك</th>
                      <th className="py-2.5 px-2">الفاتورة</th>
                      <th className="py-2.5 px-2">المبلغ</th>
                      <th className="py-2.5 px-2">التاريخ</th>
                      <th className="py-2.5 px-2">طباعة PDF / QR</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {payments.map((p) => (
                      <tr key={p.id}>
                        <td className="py-2.5 px-2 font-mono font-bold">{p.voucherNumber}</td>
                        <td className="py-2.5 px-2 font-semibold">{p.vendor.nameAr}</td>
                        <td className="py-2.5 px-2">{p.treasury.nameAr}</td>
                        <td className="py-2.5 px-2 font-mono">{p.bill?.billNumber || "—"}</td>
                        <td className="py-2.5 px-2 font-extrabold text-emerald-600 tabular-nums">
                          {fmtNum(p.amount)} {p.currency}
                        </td>
                        <td className="py-2.5 px-2 font-mono">{p.date.slice(0, 10)}</td>
                        <td className="py-2.5 px-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <button
                              type="button"
                              onClick={() => printPaymentVoucher(p)}
                              className="px-2.5 py-1 rounded-lg border border-slate-300 hover:bg-slate-100 font-bold flex items-center gap-1"
                            >
                              <Printer className="w-3.5 h-3.5" />
                              <span>طباعة / QR</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setPayoutInitialData({
                                  treasuryAccountId: p.treasuryId || p.treasury.id,
                                  sourceVoucherType: "PAYMENT_VOUCHER",
                                  sourceVoucherId: p.id,
                                  beneficiaryName: p.vendor.nameAr,
                                  beneficiaryAccountOrPhone: p.vendor.phone || "",
                                  amount: p.amount,
                                  currencyCode: p.currency || "YER",
                                  notes: `سداد سند صرف ${p.voucherNumber} للمورد ${p.vendor.nameAr}`,
                                });
                                setPayoutModalOpen(true);
                              }}
                              className="px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800 hover:bg-emerald-100 font-bold flex items-center gap-1"
                            >
                              <Send className="w-3.5 h-3.5" />
                              <span>تنفيذ التحويل البنكي</span>
                            </button>
                            {executedDispatches[p.id] && (
                              <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200 font-bold">
                                تم التحويل: {executedDispatches[p.id]}
                              </span>
                            )}
                            {!readOnly && canEditRecords && (
                              <ActionOverflowMenu
                                size="xs"
                                align="end"
                                label="خيارات السند"
                                items={[
                                  {
                                    id: "edit-payment",
                                    label: "تعديل سند الصرف",
                                    icon: <Edit3 className="w-3.5 h-3.5" />,
                                    hidden: !canApprove,
                                    onClick: () => {
                                      setEditingPaymentId(p.id);
                                      setPayVendorId(p.vendorId || p.vendor.id);
                                      setPayBillId(p.billId || p.bill?.id || "");
                                      setPayProjectId(p.projectId || "");
                                      setPaySubProjectId(p.subProjectId || p.subProject?.id || "");
                                      setPayTreasuryId(p.treasuryId || p.treasury.id);
                                      setPayDate(p.date.slice(0, 10));
                                      setPayAmount(String(p.amount));
                                      setPayRef(p.referenceNumber || "");
                                      setPayNotes(p.notes || "");
                                      setDrawerKind("payment");
                                    },
                                  },
                                  {
                                    id: "delete-payment",
                                    label: "حذف سند الصرف",
                                    icon: <Trash2 className="w-3.5 h-3.5" />,
                                    tone: "danger",
                                    confirmTitle: "حذف سند الصرف",
                                    confirmMessage: `هل أنت متأكد من حذف سند الصرف (${p.voucherNumber}) بمبلغ ${fmtNum(p.amount)} ${p.currency}؟ سيتم إعادة رصيد الفاتورة المرتبطة وعكس القيد المحاسبي.`,
                                    onClick: () => handleDeletePayment(p, true),
                                  },
                                ]}
                              />
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* SUB-TAB 4: VENDORS DIRECTORY */}
        {subTab === "vendors" && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-xl bg-slate-100/70 dark:bg-slate-800/50">
              <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                <span className="font-bold">إجمالي الموردين:</span>
                <span className="font-mono font-black">{vendors.length}</span>
                <span className="text-[10px] text-slate-400">
                  (النشطين: {vendors.filter((v) => v.isActive !== false).length} • المؤرشفين:{" "}
                  {vendors.filter((v) => v.isActive === false).length})
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowArchivedVendors((p) => !p)}
                  className={`px-3 py-1.5 rounded-xl border text-xs font-extrabold transition ${showArchivedVendors
                    ? "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-700"
                    : "bg-slate-200/50 dark:bg-slate-700/50 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-600"
                    }`}
                >
                  {showArchivedVendors ? "إخفاء المؤرشفين" : "إظهار المؤرشفين"}
                </button>
              </div>
            </div>

            {vendors.filter((v) => (showArchivedVendors ? true : v.isActive !== false)).length === 0 ? (
              <EmptyState
                title="دليل الموردين فارغ"
                description="أضف مورداً جديداً ليتم فتح حساب أستاذ فرعي له آلياً ضمن ذمم الموردين (2111xx)."
                actionLabel={!readOnly ? "إضافة مورد جديد" : undefined}
                onAction={!readOnly ? () => setDrawerKind("vendor") : undefined}
              />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {visibleVendorsAll
                  .filter((v) => (showArchivedVendors ? true : v.isActive !== false))
                  .map((v) => {
                    const isArchived = v.isActive === false;
                    const isTestRec = isSyntheticTestRecord(v);
                    return (
                      <div
                        key={v.id}
                        className={`p-4 rounded-2xl border text-xs space-y-2 transition ${isArchived
                          ? "border-amber-300/60 bg-amber-50/20 dark:bg-amber-950/10 dark:border-amber-800/40 opacity-80"
                          : "border-slate-200 dark:border-slate-700"
                          }`}
                      >
                        <div className="flex justify-between items-start gap-2">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-mono font-bold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                              {v.code} • COA {v.account.code}
                            </span>
                            {isArchived && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                                مؤرشف
                              </span>
                            )}
                            {isTestRec && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                                تجريبي
                              </span>
                            )}
                          </div>
                          {!readOnly && (
                            <ActionOverflowMenu
                              size="xs"
                              align="end"
                              label="خيارات البطاقة"
                              items={[
                                {
                                  id: "edit",
                                  label: "تعديل بيانات المورد",
                                  icon: <Edit3 className="w-3.5 h-3.5" />,
                                  onClick: () => {
                                    setEditingVendorId(v.id);
                                    setVNameAr(v.nameAr);
                                    setVNameEn(v.nameEn || "");
                                    setVPhone(v.phone);
                                    setVTax(v.taxRegistration || "");
                                    setDrawerKind("vendor");
                                  },
                                },
                                {
                                  id: "archive",
                                  label: isArchived ? "استعادة المورد" : "أرشفة المورد",
                                  icon: isArchived ? <RotateCcw className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />,
                                  tone: isArchived ? "default" : "warning",
                                  onClick: () => (isArchived ? handleRestoreVendor(v) : handleArchiveVendor(v)),
                                },
                                {
                                  id: "delete",
                                  label: isArchived ? "حذف نهائي" : "حذف المورد",
                                  icon: <Trash2 className="w-3.5 h-3.5" />,
                                  tone: "danger",
                                  dividerBefore: true,
                                  confirmTitle: `حذف المورد (${v.nameAr})`,
                                  confirmMessage:
                                    "في حال وجود حركات أو فواتير مرتبطة بهذا المورد سيتم أرشفته آلياً حفاظاً على التاريخ المالي، وإلا سيُحذف نهائياً.",
                                  onClick: () => handleDeleteVendor(v, true),
                                },
                              ]}
                            />
                          )}
                        </div>
                        <div className="font-extrabold text-sm text-slate-900 dark:text-white">{v.nameAr}</div>
                        <div className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                          <Phone className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span className="font-semibold text-slate-500 dark:text-slate-400">رقم الهاتف:</span>
                          <bdi dir="ltr" className="font-mono font-bold text-slate-800 dark:text-slate-100">
                            {v.phone || "غير مسجل"}
                          </bdi>
                        </div>
                        <div className="grid grid-cols-3 gap-2 pt-2 border-t text-center tabular-nums">
                          <div>
                            <div className="text-[10px] text-slate-400">الفواتير</div>
                            <div className="font-bold">{fmtNum(v.totalBilled)}</div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-400">المدفوع</div>
                            <div className="font-bold text-emerald-600">{fmtNum(v.totalPaid)}</div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-400">المتبقي</div>
                            <div className="font-extrabold text-rose-600">{fmtNum(v.totalDue)}</div>
                          </div>
                        </div>

                        {!readOnly && (
                          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingVendorId(v.id);
                                setVNameAr(v.nameAr);
                                setVNameEn(v.nameEn || "");
                                setVPhone(v.phone);
                                setVTax(v.taxRegistration || "");
                                setDrawerKind("vendor");
                              }}
                              className="text-indigo-600 dark:text-indigo-400 font-bold hover:underline inline-flex items-center gap-1"
                            >
                              <Edit3 className="w-3 h-3" />
                              <span>تعديل البيانات</span>
                            </button>
                            <span className="text-[10px] text-slate-400">خيارات أخرى من ⋮</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Slide-Over Drawers for Procurement Forms */}
      <SlideOverDrawer
        open={drawerKind === "po" && !readOnly}
        onClose={() => {
          setEditingPoId(null);
          setDrawerKind(null);
        }}
        title={editingPoId ? "تعديل أمر الشراء (PO)" : "إنشاء أمر شراء جديد (PO)"}
        subtitle="أصدر أمر الشراء لمتابعة الاستلام المخزني والمطابقة الثلاثية"
      >
        <form onSubmit={handleCreatePo} className="space-y-3 text-xs">
          <div>
            <label htmlFor={`${formUid}-f1`} className="block font-semibold mb-1">
              التاريخ{" "}
              {editingPoId && !canEditDate && (
                <span className="text-[10px] text-amber-600">(مقفل حسب الصلاحية)</span>
              )}
            </label>
            <UasDateInput id={`${formUid}-f1`} name="uasdateinput_field_1"
              value={poDate}
              onChange={setPoDate}
              disabled={Boolean(editingPoId) && !canEditDate}
              allowClear={false}
            />
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor={`${formUid}-f2`} className="font-semibold">المورد</label>
              <button
                type="button"
                onClick={() => setQuickVendorTarget("po")}
                className="text-[11px] font-extrabold text-emerald-600 hover:underline inline-flex items-center gap-0.5"
              >
                <Plus className="w-3 h-3" />
                <span>مورد جديد</span>
              </button>
            </div>
            <select id={`${formUid}-f2`} name="select_field_2"
              value={poVendorId}
              onChange={(e) => setPoVendorId(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            >
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.code} — {v.nameAr}
                </option>
              ))}
            </select>
          </div>
          {catalogItems.length > 0 && (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/40 dark:bg-emerald-950/20 p-2.5 space-y-1.5">
              <label htmlFor={`${formUid}-po-cat`} className="block font-bold text-emerald-900 dark:text-emerald-200">
                اختيار صنف من الكتالوج الموحد (اختياري)
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                <input id="fld-procurementtab-1" name="fld_procurementtab_2" aria-label="بحث باسم الصنف / SKU / الباركود..."
                  type="text"
                  value={poCatalogQuery}
                  onChange={(e) => setPoCatalogQuery(e.target.value)}
                  placeholder="بحث باسم الصنف / SKU / الباركود..."
                  className="rounded-xl border border-slate-300 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                />
                <select name="fld_procurementtab_3"
                  id={`${formUid}-po-cat`}
                  value={poItemId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setPoItemId(id);
                    const picked = catalogItems.find((c) => c.id === id);
                    if (picked) {
                      setPoDesc(`${picked.nameAr} (${picked.sku})`);
                      setPoUnit(picked.baseUnit?.nameAr || "وحدة");
                      const p = Number(picked.purchasePrice || picked.wholesalePrice || 0);
                      if (p > 0) setPoUnitPrice(String(p));
                      if (!poQty) setPoQty("1");
                    }
                  }}
                  className="rounded-xl border border-slate-300 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                >
                  <option value="">-- كتابة وصف حر أو اختيار صنف --</option>
                  {catalogItems
                    .filter((c) => {
                      const q = poCatalogQuery.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        c.nameAr.toLowerCase().includes(q) ||
                        c.sku.toLowerCase().includes(q) ||
                        (c.barcode || "").toLowerCase().includes(q)
                      );
                    })
                    .slice(0, 120)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.nameAr} ({c.sku})
                      </option>
                    ))}
                </select>
              </div>
            </div>
          )}
          <div>
            <label htmlFor={`${formUid}-f5`} className="block font-semibold mb-1">وصف الصنف / التوريد *</label>
            <input id={`${formUid}-f5`} name="input_field_5"
              value={poDesc}
              onChange={(e) => setPoDesc(e.target.value)}
              placeholder="مثال: مواد غذائية وبضائع جملة"
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            />
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label htmlFor={`${formUid}-f6`} className="block font-semibold mb-1">الوحدة</label>
              <SelectWithOther id={`${formUid}-f6`} name="selectwithother_field_6"
                value={poUnit}
                onChange={setPoUnit}
                options={[
                  "كرتون",
                  "كيس",
                  "حبة",
                  "طرد",
                  "كجم",
                  "لتر",
                  "طن",
                  "درزن",
                  "صندوق",
                  "متر",
                  "برميل",
                ]}
                otherOptionLabel="وحدة مخصصة"
                customPlaceholder="أدخل وحدة القياس..."
                className="w-full rounded-xl border border-slate-300 bg-transparent px-2 py-2 text-xs"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f7`} className="block font-semibold mb-1">الكمية</label>
              <input id={`${formUid}-f7`} name="number_field_7"
                type="number"
                value={poQty}
                onChange={(e) => setPoQty(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-transparent px-2 py-2 tabular-nums"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f8`} className="block font-semibold mb-1">سعر الوحدة</label>
              <input id={`${formUid}-f8`} name="number_field_8"
                type="number"
                value={poUnitPrice}
                onChange={(e) => setPoUnitPrice(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-transparent px-2 py-2 tabular-nums"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor={`${formUid}-f9`} className="block font-semibold mb-1">العملة</label>
              <select id={`${formUid}-f9`} name="select_field_9"
                value={poCurrency}
                onChange={(e) => setPoCurrency(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
              >
                <option value="YER">YER</option>
                <option value="SAR">SAR</option>
                <option value="USD">USD</option>
              </select>
            </div>
            <div className="flex flex-col justify-end pb-1">
              <div className="text-[11px] text-slate-500">الإجمالي:</div>
              <div className="font-extrabold text-emerald-600 tabular-nums">
                {fmtNum((Number(poQty) || 0) * (Number(poUnitPrice) || 0))} {poCurrency}
              </div>
            </div>
          </div>
          <input id={`${formUid}-f25`} name="input_field_25" aria-label="ملاحظات أمر الشراء"
            value={poNotes}
            onChange={(e) => setPoNotes(e.target.value)}
            placeholder="ملاحظات أمر الشراء..."
            className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
          />
          <button type="submit" className="w-full py-2.5 rounded-xl accent-bg font-extrabold">
            {editingPoId ? "حفظ تعديلات أمر الشراء" : "إصدار أمر الشراء"}
          </button>
        </form>
      </SlideOverDrawer>

      <SlideOverDrawer
        open={drawerKind === "bill" && !readOnly && canApprove}
        onClose={() => {
          setEditingBillId(null);
          setDrawerKind(null);
        }}
        title={editingBillId ? "تعديل فاتورة مورد" : "إثبات فاتورة مورد"}
        subtitle="ترحيل قيد مزدوج آلي للمخزون/المصروف وذمم الموردين (2111xx)"
      >
        <form onSubmit={handleCreateBill} className="space-y-3 text-xs">
          <div>
            <label htmlFor={`${formUid}-f10`} className="block font-semibold mb-1">
              التاريخ{" "}
              {editingBillId && !canEditDate && (
                <span className="text-[10px] text-amber-600">(مقفل حسب الصلاحية)</span>
              )}
            </label>
            <UasDateInput id={`${formUid}-f10`} name="uasdateinput_field_10"
              value={billDate}
              onChange={setBillDate}
              disabled={Boolean(editingBillId) && !canEditDate}
              allowClear={false}
            />
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor={`${formUid}-f11`} className="font-semibold">المورد</label>
              {!editingBillId && (
                <button
                  type="button"
                  onClick={() => setQuickVendorTarget("bill")}
                  className="text-[11px] font-extrabold text-emerald-600 hover:underline inline-flex items-center gap-0.5"
                >
                  <Plus className="w-3 h-3" />
                  <span>مورد جديد</span>
                </button>
              )}
            </div>
            <select id={`${formUid}-f11`} name="select_field_11"
              value={billVendorId}
              onChange={(e) => setBillVendorId(e.target.value)}
              disabled={Boolean(editingBillId)}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 disabled:opacity-50"
            >
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.nameAr} ({v.account.code})
                </option>
              ))}
            </select>
          </div>
          {catalogItems.length > 0 && !editingBillId && (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/40 dark:bg-emerald-950/20 p-2.5 grid grid-cols-3 gap-2 items-end">
              <div className="col-span-2">
                <label htmlFor={`${formUid}-bill-cat`} className="block font-bold text-emerald-900 dark:text-emerald-200 mb-1">
                  صنف من الكتالوج الموحد (اختياري)
                </label>
                <select name="fld_procurementtab_4"
                  id={`${formUid}-bill-cat`}
                  value={billItemId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setBillItemId(id);
                    const picked = catalogItems.find((c) => c.id === id);
                    if (picked) {
                      setBillIsInventory(true);
                      const qty = Math.max(1, Number(billItemQty) || 1);
                      const unitCost = Number(picked.purchasePrice || picked.wholesalePrice || 0);
                      if (unitCost > 0) setBillAmount(String(unitCost * qty));
                    }
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                >
                  <option value="">-- بدون ربط صنف محدد --</option>
                  {catalogItems.slice(0, 120).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.nameAr} ({c.sku})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={`${formUid}-bill-qty`} className="block font-bold mb-1">الكمية</label>
                <input name="fld_procurementtab_5"
                  id={`${formUid}-bill-qty`}
                  type="number"
                  min="1"
                  value={billItemQty}
                  onChange={(e) => {
                    const q = e.target.value;
                    setBillItemQty(q);
                    const picked = catalogItems.find((c) => c.id === billItemId);
                    if (picked) {
                      const unitCost = Number(picked.purchasePrice || picked.wholesalePrice || 0);
                      if (unitCost > 0) setBillAmount(String(unitCost * Math.max(1, Number(q) || 1)));
                    }
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-white dark:bg-slate-900 px-2 py-1.5 font-mono"
                />
              </div>
            </div>
          )}
          <div>
            <label htmlFor={`${formUid}-f14`} className="block font-semibold mb-1">أمر الشراء المرتبط (اختياري للمطابقة)</label>
            <select id={`${formUid}-f14`} name="select_field_14"
              value={billPoId}
              onChange={(e) => setBillPoId(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            >
              <option value="">فاتورة مباشرة بدون أمر شراء</option>
              {pos.map((po) => (
                <option key={po.id} value={po.id}>
                  {po.poNumber} — {po.vendor.nameAr} ({fmtNum(po.grandTotal)})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${formUid}-f15`} className="block font-semibold mb-1">إجمالي الفاتورة (YER) *</label>
            <input id={`${formUid}-f15`} name="bill_total_amount"
              type="number"
              value={billAmount}
              onChange={(e) => setBillAmount(e.target.value)}
              required
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 tabular-nums"
            />
          </div>
          <details className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/40 p-3">
            <summary className="cursor-pointer select-none text-[11px] font-extrabold text-slate-700 dark:text-slate-200">
              خيارات محاسبية ومتقدمة (التوجيه، مركز التكلفة، الملاحظات)
            </summary>
            <div className="pt-3 space-y-3">
              <AccountingDirectionSelector
                label="التوجيه المحاسبي (الطرف المدين)"
                value={{
                  accountId: billDebitAccountId,
                  accountCode: billDebitCode,
                  isCustom: Boolean(billCustomAccount),
                  customAccount: billCustomAccount,
                }}
                onChange={(val) => {
                  if (val.isCustom) {
                    setBillCustomAccount(val.customAccount);
                    setBillDebitAccountId(undefined);
                    setBillDebitCode(val.customAccount?.code || "");
                    setBillIsInventory(false);
                  } else {
                    setBillCustomAccount(undefined);
                    setBillDebitAccountId(val.accountId);
                    setBillDebitCode(val.accountCode || "");
                    setBillIsInventory(Boolean(val.accountCode?.startsWith("113")));
                  }
                }}
                allowedTypes={["ASSET", "EXPENSE"]}
                defaultParentCode="113200"
              />
              <CostCenterSelector id={`${formUid}-f26`} name="bill_cost_center" value={billCostCenterId} onChange={setBillCostCenterId} />
              <input id={`${formUid}-f27`} name="bill_notes" aria-label="ملاحظات / رقم فاتورة المورد"
                value={billNotes}
                onChange={(e) => setBillNotes(e.target.value)}
                placeholder="ملاحظات / رقم فاتورة المورد..."
                className="w-full rounded-xl border border-slate-300 bg-white dark:bg-slate-900 px-3 py-2"
              />
            </div>
          </details>
          <SaveDraftButton
            module="PROCUREMENT"
            formType="PURCHASE_BILL"
            entityId={editingBillId}
            getTitleAr={() => `مسودة فاتورة مورد (${billDate})`}
            getPayload={() => ({ vendorId: billVendorId, projectId: billProjectId, subProjectId: billSubProjectId, date: billDate, totalAmount: Number(billAmount) || 0, notes: billNotes, costCenterId: billCostCenterId || null })}
            getTotalAmount={() => Number(billAmount) || null}
            actor={actorPayload}
            onToast={onToast}
            className="w-full"
          />
          <button type="submit" className="w-full py-2.5 rounded-xl accent-bg font-extrabold">
            {editingBillId ? "حفظ تعديلات الفاتورة وإعادة الترحيل" : "اعتماد وترحيل الفاتورة للـ GL"}
          </button>
        </form>
      </SlideOverDrawer>

      <SlideOverDrawer
        open={drawerKind === "payment" && !readOnly && canApprove}
        onClose={() => {
          setEditingPaymentId(null);
          setDrawerKind(null);
        }}
        title={editingPaymentId ? "تعديل سند صرف مورد (PV)" : "إصدار سند صرف لمورد (PV)"}
        subtitle="تخفيض رصيد الخزينة أو البنك وترحيل القيد المزدوج"
      >
        <form onSubmit={handleCreatePayment} className="space-y-3 text-xs">
          <div>
            <label htmlFor={`${formUid}-f16`} className="block font-semibold mb-1">
              التاريخ{" "}
              {editingPaymentId && !canEditDate && (
                <span className="text-[10px] text-amber-600">(مقفل حسب الصلاحية)</span>
              )}
            </label>
            <UasDateInput id={`${formUid}-f16`} name="uasdateinput_field_16"
              value={payDate}
              onChange={(v) => {
                payEditedFields.current.add("date");
                setPayDate(v);
              }}
              disabled={Boolean(editingPaymentId) && !canEditDate}
              allowClear={false}
            />
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor={`${formUid}-f17`} className="font-semibold">المورد</label>
              {!editingPaymentId && (
                <button
                  type="button"
                  onClick={() => setQuickVendorTarget("payment")}
                  className="text-[11px] font-extrabold text-emerald-600 hover:underline inline-flex items-center gap-0.5"
                >
                  <Plus className="w-3 h-3" />
                  <span>مورد جديد</span>
                </button>
              )}
            </div>
            <select id={`${formUid}-f17`} name="select_field_17"
              value={payVendorId}
              onChange={(e) => setPayVendorId(e.target.value)}
              disabled={Boolean(editingPaymentId)}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 disabled:opacity-50"
            >
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.nameAr} (المتبقي: {fmtNum(v.totalDue)})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${formUid}-f18`} className="block font-semibold mb-1">الفاتورة (اختياري)</label>
            <select id={`${formUid}-f18`} name="select_field_18"
              value={payBillId}
              onChange={(e) => {
                const bid = e.target.value;
                setPayBillId(bid);
                if (bid) {
                  const b = bills.find((x) => x.id === bid);
                  if (b) {
                    setPayProjectId(b.projectId);
                    setPaySubProjectId(b.subProjectId || b.subProject?.id || "");
                  }
                }
              }}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            >
              <option value="">دفعة عامة للمورد</option>
              {bills
                .filter((b) => b.vendorId === payVendorId && b.balanceDue > 0)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.billNumber} (متبقي: {fmtNum(b.balanceDue)})
                  </option>
                ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${formUid}-f21`} className="block font-semibold mb-1">حساب الخزينة / البنك الدافع</label>
            <select id={`${formUid}-f21`} name="select_field_21"
              value={payTreasuryId}
              onChange={(e) => setPayTreasuryId(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            >
              {treasuryAccounts.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} (رصيد: {fmtNum(t.balanceYER)} YER)
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${formUid}-f22`} className="block font-semibold mb-1">المبلغ المدفوع *</label>
            <input id={`${formUid}-f22`} name="number_field_22"
              type="number"
              value={payAmount}
              onChange={(e) => {
                payEditedFields.current.add("amount");
                setPayAmount(e.target.value);
              }}
              required
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 tabular-nums"
            />
          </div>
          <input id={`${formUid}-f28`} name="input_field_28" aria-label="رقم الحوالة / المرجع البنكي"
            value={payRef}
            onChange={(e) => {
              payEditedFields.current.add("reference");
              setPayRef(e.target.value);
            }}
            placeholder="رقم الحوالة / المرجع البنكي"
            className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
          />
          <PaymentAttachmentField
            isAr
            idPrefix={`${formUid}-payproof`}
            process={processPaymentProof}
            onSuggestions={applyPaymentOcr}
            onChange={(v) => {
              if (!v) setPayAttachmentIds([]);
              else if (v.attachmentId) setPayAttachmentIds((prev) => Array.from(new Set([...prev, v.attachmentId as string])));
            }}
          />
          <CostCenterSelector id={`${formUid}-f29`} name="costcenterselector_field_29" value={payCostCenterId} onChange={setPayCostCenterId} />
          <SaveDraftButton
            module="PROCUREMENT"
            formType="PAYMENT_VOUCHER"
            entityId={editingPaymentId}
            getTitleAr={() => `مسودة سند صرف مورد (${payDate})`}
            getPayload={() => ({ vendorId: payVendorId, billId: payBillId, treasuryId: payTreasuryId, date: payDate, amount: Number(payAmount) || 0, referenceNumber: payRef, notes: payNotes, costCenterId: payCostCenterId || null })}
            getTotalAmount={() => Number(payAmount) || null}
            actor={actorPayload}
            onToast={onToast}
            className="w-full"
          />
          <input id={`${formUid}-f30`} name="input_field_30" aria-label="البيان"
            value={payNotes}
            onChange={(e) => {
              payEditedFields.current.add("notes");
              setPayNotes(e.target.value);
            }}
            placeholder="البيان..."
            className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
          />
          <button type="submit" className="w-full py-2.5 rounded-xl accent-bg font-extrabold">
            {editingPaymentId ? "حفظ تعديلات سند الصرف" : "ترحيل سند الصرف وإصدار القيد"}
          </button>
        </form>
      </SlideOverDrawer>

      <SlideOverDrawer
        open={drawerKind === "vendor" && !readOnly}
        onClose={() => {
          setEditingVendorId(null);
          setDrawerKind(null);
        }}
        title={editingVendorId ? "تعديل بيانات المورد" : "إضافة مورد جديد"}
        subtitle="ربط آلي بشجرة الحسابات ضمن ذمم الموردين (2111xx)"
      >
        <form onSubmit={handleCreateVendor} className="space-y-3 text-xs">
          <input id={`${formUid}-f31`} name="input_field_31" aria-label="اسم المورد / الشركة *"
            value={vNameAr}
            onChange={(e) => setVNameAr(e.target.value)}
            required
            placeholder="اسم المورد / الشركة *"
            className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
          />
          <input id={`${formUid}-f32`} name="input_field_32" aria-label="Vendor Name (English - Optional)"
            value={vNameEn}
            onChange={(e) => setVNameEn(e.target.value)}
            placeholder="Vendor Name (English - Optional)"
            className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
          />
          <div>
            <label htmlFor={`${formUid}-f23`} className="block font-bold mb-1">رقم هاتف المورد</label>
            <PhoneContactInput id={`${formUid}-f23`} name="phonecontactinput_field_23"
              value={vPhone}
              onChange={setVPhone}
              onContactSelected={(c) => {
                if (!vNameAr.trim() && c.name) setVNameAr(c.name);
              }}
              fallbackContacts={vendors.map((v) => ({
                id: v.id,
                name: v.nameAr,
                phone: v.phone || "",
                subtitle: v.code,
              }))}
              placeholder="رقم الهاتف"
              inputClassName="flex-1 min-w-0 rounded-xl border border-slate-300 bg-transparent px-3 py-2 font-mono text-right"
            />
          </div>
          <input id={`${formUid}-f33`} name="input_field_33" aria-label="الرقم الضريبي (اختياري)"
            value={vTax}
            onChange={(e) => setVTax(e.target.value)}
            placeholder="الرقم الضريبي (اختياري)"
            className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
          />
          <CostCenterSelector id={`${formUid}-f34`} name="costcenterselector_field_34" value={vCostCenterId} onChange={setVCostCenterId} />
          <SaveDraftButton
            module="PROCUREMENT"
            formType="VENDOR"
            entityId={editingVendorId}
            getTitleAr={() => `مسودة مورد: ${vNameAr.trim() || "جديد"}`}
            getPayload={() => ({ nameAr: vNameAr, nameEn: vNameEn, phone: vPhone, taxRegistration: vTax, costCenterId: vCostCenterId || null })}
            actor={actorPayload}
            onToast={onToast}
            className="w-full"
          />
          <button type="submit" className="w-full py-2.5 rounded-xl accent-bg font-extrabold">
            {editingVendorId ? "حفظ تعديلات المورد" : "حفظ المورد وإنشاء حساب أستاذ فرعي"}
          </button>
        </form>
      </SlideOverDrawer>

      <QuickMasterCreateModal
        open={quickVendorTarget !== null}
        mode="vendor"
        currentUser={currentUser}
        onClose={() => setQuickVendorTarget(null)}
        onCreatedVendor={(created) => {
          const newVendorItem: VendorItem = {
            id: created.id,
            code: created.code,
            nameAr: created.nameAr,
            nameEn: created.nameEn || null,
            phone: created.phone,
            email: null,
            taxRegistration: null,
            account: { id: created.accountId, code: "", nameAr: created.nameAr },
            poCount: 0,
            billCount: 0,
            totalBilled: 0,
            totalPaid: 0,
            totalDue: 0,
          };
          setVendors((prev) => [...prev, newVendorItem]);
          if (quickVendorTarget === "po") setPoVendorId(created.id);
          else if (quickVendorTarget === "bill") setBillVendorId(created.id);
          else if (quickVendorTarget === "payment") setPayVendorId(created.id);
          void loadAll();
        }}
        onToast={onToast}
      />

      {/* Shared Bank / Wallet Payout Execution Gateway Modal */}
      <BankPayoutModal
        isOpen={payoutModalOpen}
        onClose={() => {
          setPayoutModalOpen(false);
          setPayoutInitialData(null);
        }}
        treasuryAccounts={treasuryAccounts}
        currentUser={currentUser}
        initialData={payoutInitialData}
        onSuccess={(dispatch) => {
          if (dispatch?.sourceVoucherId) {
            setExecutedDispatches((prev) => ({
              ...prev,
              [dispatch.sourceVoucherId]:
                dispatch.externalReferenceId || dispatch.dispatchNumber,
            }));
          }
          void loadAll();
          void onRefreshState();
        }}
        onToast={onToast}
      />
      {confirmDialog}
    </section>
  );
}

