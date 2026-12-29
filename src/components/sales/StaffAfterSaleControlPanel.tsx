"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  FileEdit,
  FilePlus2,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { fmtNum } from "@/lib/formulas";
import { formatIsoToDmy, formatMoney } from "@/lib/uiFormatters";
import type {
  AfterSaleRequestType,
  AfterSaleRequestView,
  StaffPostedInvoiceControlView,
} from "@/lib/sales/afterSaleControlEngine";
import type { DirectSalesDraftSummary } from "@/lib/sales/directSalesDraftEngine";
import type { UasTreasuryAccount } from "@/types/uas";

interface StaffAfterSaleControlPanelProps {
  treasuryAccounts: UasTreasuryAccount[];
  readOnly?: boolean;
  onOpenDraftInComposer: (draftId: string) => void;
  onRefreshState?: () => Promise<void>;
  onToast: (msg: string) => void;
}

const REQUEST_TYPE_LABEL: Record<AfterSaleRequestType, string> = {
  PARTIAL_RETURN: "مرتجع جزئي",
  FULL_REFUND: "استرداد وإلغاء كامل",
  EDIT_INVOICE: "تعديل فاتورة",
};

export function StaffAfterSaleControlPanel({
  treasuryAccounts,
  readOnly = false,
  onOpenDraftInComposer,
  onRefreshState,
  onToast,
}: StaffAfterSaleControlPanelProps) {
  const [requests, setRequests] = useState<AfterSaleRequestView[]>([]);
  const [drafts, setDrafts] = useState<DirectSalesDraftSummary[]>([]);
  const [postedInvoices, setPostedInvoices] = useState<StaffPostedInvoiceControlView[]>([]);
  const [canMutatePostedBills, setCanMutatePostedBills] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [invoiceQuery, setInvoiceQuery] = useState("");
  const [activeSection, setActiveSection] = useState<"requests" | "posted" | "drafts">("requests");

  // Modal state for Partial Return, Full Void, or Edit (Reverse + Re-Issue)
  const [modalMode, setModalMode] = useState<
    "PARTIAL_RETURN" | "FULL_VOID" | "EDIT_REISSUE" | null
  >(null);
  const [targetInvoice, setTargetInvoice] = useState<StaffPostedInvoiceControlView | null>(null);
  const [linkedRequestId, setLinkedRequestId] = useState<string | null>(null);
  const [modalReason, setModalReason] = useState("");
  const [modalTreasuryId, setModalTreasuryId] = useState(treasuryAccounts[0]?.id || "t1");
  const [modalCashInput, setModalCashInput] = useState("");
  const [modalLines, setModalLines] = useState<
    Array<{
      invoiceItemId: string | null;
      itemId: string | null;
      warehouseId: string | null;
      description: string;
      unitId: string | null;
      unitCode: string;
      unitLabel: string;
      factorToBase: number;
      maxQty: number;
      quantity: string;
      unitPrice: string;
    }>
  >([]);

  const loadAfterSaleData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/sales/gate-queue?scope=after_sale", { cache: "no-store" }).catch(
        () => null
      );
      if (!res?.ok) return;
      const d = (await res.json()) as {
        requests?: AfterSaleRequestView[];
        drafts?: DirectSalesDraftSummary[];
        postedInvoices?: StaffPostedInvoiceControlView[];
        canMutatePostedBills?: boolean;
      };
      if (Array.isArray(d.requests)) setRequests(d.requests);
      if (Array.isArray(d.drafts)) setDrafts(d.drafts);
      if (Array.isArray(d.postedInvoices)) setPostedInvoices(d.postedInvoices);
      setCanMutatePostedBills(Boolean(d.canMutatePostedBills));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadAfterSaleData();
    });
    return () => {
      active = false;
    };
  }, [loadAfterSaleData]);

  const pendingReqCount = useMemo(
    () => requests.filter((r) => r.requestStatus === "PENDING_STAFF_APPROVAL").length,
    [requests]
  );

  const filteredPosted = useMemo(() => {
    const q = invoiceQuery.trim().toLowerCase();
    if (!q) return postedInvoices;
    return postedInvoices.filter(
      (inv) =>
        inv.invoiceNumber.toLowerCase().includes(q) ||
        inv.customerName.toLowerCase().includes(q) ||
        inv.customerPhone.includes(q)
    );
  }, [postedInvoices, invoiceQuery]);

  function openActionModal(
    mode: "PARTIAL_RETURN" | "FULL_VOID" | "EDIT_REISSUE",
    inv: StaffPostedInvoiceControlView,
    req?: AfterSaleRequestView
  ) {
    setModalMode(mode);
    setTargetInvoice(inv);
    setLinkedRequestId(req?.id ?? null);
    setModalReason(req?.reason || "");
    setModalTreasuryId(treasuryAccounts[0]?.id || "t1");

    const reqLineMap = new Map<string, number>();
    if (req?.requestedLines) {
      for (const rl of req.requestedLines) {
        if (rl.invoiceItemId) reqLineMap.set(rl.invoiceItemId, rl.quantity);
      }
    }

    const mapped = inv.lines.map((l) => {
      const preQty =
        mode === "PARTIAL_RETURN"
          ? reqLineMap.has(l.id)
            ? String(reqLineMap.get(l.id))
            : "0"
          : reqLineMap.has(l.id)
            ? String(reqLineMap.get(l.id))
            : String(l.quantity);
      return {
        invoiceItemId: l.id,
        itemId: l.itemId,
        warehouseId: l.warehouseId,
        description: l.description,
        unitId: l.unitId,
        unitCode: l.unitCode,
        unitLabel: l.unitLabel,
        factorToBase: l.factorToBase,
        maxQty: l.quantity,
        quantity: preQty,
        unitPrice: String(l.unitPrice),
      };
    });
    setModalLines(mapped);
    if (mode === "PARTIAL_RETURN") {
      const est = mapped.reduce(
        (s, l) => s + (Number(l.quantity) || 0) * (Number(l.unitPrice) || 0),
        0
      );
      setModalCashInput(String(Math.min(est, inv.paidAmount)));
    } else if (mode === "EDIT_REISSUE") {
      setModalCashInput(String(inv.paidAmount));
    } else {
      setModalCashInput(String(inv.paidAmount));
    }
  }

  async function handleRejectRequest(req: AfterSaleRequestView) {
    setBusyKey(`rej-${req.id}`);
    try {
      const res = await fetch("/api/sales/gate-queue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": `asr-rej-${req.id}-${Date.now()}`,
        },
        body: JSON.stringify({
          action: "AFTER_SALE_REJECT",
          requestId: req.id,
          reason: "تم رفض الطلب بعد مراجعة الموظف المختص",
        }),
      });
      const d = (await res.json()) as { error?: string };
      if (!res.ok) {
        onToast(d.error || "تعذر رفض الطلب");
        return;
      }
      onToast(`تم رفض طلب ما بعد البيع ${req.requestNumber} وتسجيله في سجل التدقيق`);
      await loadAfterSaleData();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDeleteDraft(draft: DirectSalesDraftSummary) {
    setBusyKey(`del-draft-${draft.id}`);
    try {
      const res = await fetch("/api/sales/gate-queue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": `asr-del-draft-${draft.id}-${Date.now()}`,
        },
        body: JSON.stringify({
          action: "AFTER_SALE_DELETE_DRAFT",
          draftId: draft.id,
        }),
      });
      const d = (await res.json()) as { error?: string };
      if (!res.ok) {
        onToast(d.error || "تعذر حذف المسودة");
        return;
      }
      onToast(`🗑️ تم حذف المسودة ${draft.invoiceNumber} وفك أي حجوزات مخزنية مبدئية`);
      await Promise.all([loadAfterSaleData(), onRefreshState?.()]);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleExecuteModalAction(e: React.FormEvent) {
    e.preventDefault();
    if (!modalMode || !targetInvoice || busyKey) return;
    setBusyKey(`exec-${targetInvoice.id}`);
    try {
      const actionMap = {
        PARTIAL_RETURN: "AFTER_SALE_PARTIAL_RETURN",
        FULL_VOID: "AFTER_SALE_FULL_VOID",
        EDIT_REISSUE: "AFTER_SALE_EDIT_REISSUE",
      } as const;

      const itemsPayload = modalLines
        .map((l) => ({
          invoiceItemId: l.invoiceItemId,
          itemId: l.itemId,
          warehouseId: l.warehouseId,
          description: l.description,
          unitId: l.unitId,
          unitCode: l.unitCode,
          unitLabel: l.unitLabel,
          factorToBase: l.factorToBase,
          quantity: Math.max(0, Number(l.quantity) || 0),
          unitPrice: Math.max(0, Number(l.unitPrice) || 0),
        }))
        .filter((l) => l.quantity > 0);

      const res = await fetch("/api/sales/gate-queue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": `asr-${modalMode}-${targetInvoice.id}-${Date.now()}`,
        },
        body: JSON.stringify({
          action: actionMap[modalMode],
          invoiceId: targetInvoice.id,
          requestId: linkedRequestId,
          reason: modalReason.trim() || "تنفيذ معتمد من لوحة التحكم",
          treasuryAccountId: modalTreasuryId,
          ...(modalMode === "PARTIAL_RETURN"
            ? { refundCashAmount: Math.max(0, Number(modalCashInput) || 0), items: itemsPayload }
            : {}),
          ...(modalMode === "EDIT_REISSUE"
            ? { creditPaid: Math.max(0, Number(modalCashInput) || 0), items: itemsPayload }
            : {}),
        }),
      });
      const d = (await res.json()) as {
        error?: string;
        creditNote?: { invoiceNumber: string };
        voidedInvoiceNumber?: string;
        reissuedInvoice?: { invoiceNumber: string };
      };
      if (!res.ok) {
        onToast(d.error || "تعذر تنفيذ إجراء ما بعد البيع");
        return;
      }

      if (modalMode === "PARTIAL_RETURN") {
        onToast(
          `✅ تم إصدار إشعار دائن ومرتجع جزئي (${d.creditNote?.invoiceNumber || ""}) واسترداد المخزون وتكلفة المبيعات`
        );
      } else if (modalMode === "FULL_VOID") {
        onToast(
          `✅ تم الإلغاء الكامل والاسترداد للفاتورة ${d.voidedInvoiceNumber || targetInvoice.invoiceNumber} وعكس القيود والخزينة`
        );
      } else {
        onToast(
          `✅ تم عكس ${targetInvoice.invoiceNumber} وإعادة إصدار الفاتورة المعدّلة ${d.reissuedInvoice?.invoiceNumber || ""}`
        );
      }
      setModalMode(null);
      setTargetInvoice(null);
      await Promise.all([loadAfterSaleData(), onRefreshState?.()]);
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="space-y-4 text-xs" data-testid="staff-after-sale-control-panel">
      {/* Header & Sub-Sections */}
      <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-black text-sm flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-indigo-600" />
            <span>لوحة التحكم فيما بعد البيع (المرتجعات، الاسترداد، تعديل وإلغاء الفواتير)</span>
          </div>
          <button
            type="button"
            onClick={() => void loadAfterSaleData()}
            disabled={loading}
            className="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>تحديث</span>
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            data-testid="after-sale-tab-requests"
            onClick={() => setActiveSection("requests")}
            className={`px-3 py-1.5 rounded-xl font-extrabold border text-[11px] inline-flex items-center gap-1.5 ${
              activeSection === "requests"
                ? "accent-bg border-transparent"
                : "border-slate-300 dark:border-slate-700"
            }`}
          >
            <span>طلبات العملاء الواردة</span>
            <span className="font-mono px-1.5 rounded-full bg-black/10 text-[10px]">
              {pendingReqCount} معلق / {requests.length}
            </span>
          </button>
          <button
            type="button"
            data-testid="after-sale-tab-posted"
            onClick={() => setActiveSection("posted")}
            className={`px-3 py-1.5 rounded-xl font-extrabold border text-[11px] inline-flex items-center gap-1.5 ${
              activeSection === "posted"
                ? "accent-bg border-transparent"
                : "border-slate-300 dark:border-slate-700"
            }`}
          >
            <span>الفواتير المرحلة (مرتجع / عكس / تعديل)</span>
            <span className="font-mono px-1.5 rounded-full bg-black/10 text-[10px]">
              {postedInvoices.length}
            </span>
          </button>
          <button
            type="button"
            data-testid="after-sale-tab-drafts"
            onClick={() => setActiveSection("drafts")}
            className={`px-3 py-1.5 rounded-xl font-extrabold border text-[11px] inline-flex items-center gap-1.5 ${
              activeSection === "drafts"
                ? "accent-bg border-transparent"
                : "border-slate-300 dark:border-slate-700"
            }`}
          >
            <span>المسودات (تعديل / حذف مباشر)</span>
            <span className="font-mono px-1.5 rounded-full bg-black/10 text-[10px]">
              {drafts.length}
            </span>
          </button>
        </div>
      </div>

      {/* Section 1: Customer After-Sale Requests (Approval / Rejection Queue) */}
      {activeSection === "requests" && (
        <div className="space-y-2.5">
          {requests.length === 0 ? (
            <div className="card-surface rounded-2xl p-8 border border-dashed border-slate-300 dark:border-slate-700 text-center text-slate-500">
              لا توجد طلبات ما بعد البيع واردة من شاشات العملاء حالياً.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {requests.map((r) => {
                const matchedInv = postedInvoices.find((i) => i.id === r.invoiceId) || null;
                const isPending = r.requestStatus === "PENDING_STAFF_APPROVAL";
                return (
                  <div
                    key={r.id}
                    data-testid={`after-sale-req-card-${r.requestNumber}`}
                    className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-black text-sm flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-indigo-700 dark:text-indigo-300">
                            {r.requestNumber}
                          </span>
                          <span
                            data-testid={`after-sale-origin-badge-${r.requestNumber}`}
                            className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                              r.sourceChannel === "CLIENT_PORTAL"
                                ? "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200"
                                : "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
                            }`}
                          >
                            {r.sourceChannel === "CLIENT_PORTAL"
                              ? "بوابة عملاء"
                              : r.sourceChannel === "KIOSK"
                                ? "كشك حضوري"
                                : "داخلي"}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200 text-[10px] font-extrabold">
                            {REQUEST_TYPE_LABEL[r.requestType]}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 font-bold mt-0.5">
                          فاتورة: <strong className="font-mono">{r.invoiceNumber}</strong> • العميل:{" "}
                          {r.customerName}
                        </div>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                          isPending
                            ? "bg-amber-100 text-amber-900"
                            : r.requestStatus === "APPROVED_EXECUTED"
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-rose-100 text-rose-800"
                        }`}
                      >
                        {isPending
                          ? "بانتظار الاعتماد"
                          : r.requestStatus === "APPROVED_EXECUTED"
                            ? "منفّذ"
                            : "مرفوض"}
                      </span>
                    </div>

                    <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 text-[11px] space-y-1">
                      <div>
                        <strong>السبب:</strong> {r.reason}
                      </div>
                      {r.requestedLines.length > 0 && (
                        <div className="text-[10px] text-slate-600 dark:text-slate-300">
                          الأصناف ({r.requestedLines.length}):{" "}
                          {r.requestedLines
                            .map((l) => `${l.description} ×${fmtNum(l.quantity)}`)
                            .join(" ، ")}
                        </div>
                      )}
                      {r.executedDocumentNumber && (
                        <div className="font-mono text-emerald-700 dark:text-emerald-300 font-bold">
                          المستند المنفّذ: {r.executedDocumentNumber}
                        </div>
                      )}
                    </div>

                    {isPending && !readOnly && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {canMutatePostedBills && matchedInv && matchedInv.status !== "VOIDED" && (
                          <button
                            type="button"
                            onClick={() =>
                              openActionModal(
                                r.requestType === "FULL_REFUND"
                                  ? "FULL_VOID"
                                  : r.requestType === "EDIT_INVOICE"
                                    ? "EDIT_REISSUE"
                                    : "PARTIAL_RETURN",
                                matchedInv,
                                r
                              )
                            }
                            className="px-3 py-1.5 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>مراجعة واعتماد وتنفيذ</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyKey === `rej-${r.id}`}
                          onClick={() => void handleRejectRequest(r)}
                          className="px-3 py-1.5 rounded-xl border border-rose-300 text-rose-700 font-extrabold inline-flex items-center gap-1"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>رفض الطلب</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Section 2: Posted Invoices Direct Control (Partial Return, Full Void, Edit Reverse+Re-Issue) */}
      {activeSection === "posted" && (
        <div className="space-y-3">
          <div className="relative max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
            <input id="fld-staffaftersalecontrolpanel-1" name="fld_staffaftersalecontrolpanel_2" aria-label="بحث برقم الفاتورة أو اسم العميل أو الجوال..."
              type="text"
              value={invoiceQuery}
              onChange={(e) => setInvoiceQuery(e.target.value)}
              placeholder="بحث برقم الفاتورة أو اسم العميل أو الجوال..."
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pr-9 pl-3 py-2 font-bold"
            />
          </div>

          {!canMutatePostedBills && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 text-amber-900 dark:text-amber-200 font-bold flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>صلاحيتك الحالية للعرض فقط — تعديل أو عكس أو استرداد الفواتير المرحلة محصور بالمحاسب أو مدير المبيعات.</span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {filteredPosted.map((inv) => {
              const isVoided = inv.status === "VOIDED" || inv.documentStatus === "VOIDED";
              return (
                <div
                  key={inv.id}
                  data-testid={`after-sale-posted-card-${inv.invoiceNumber}`}
                  className={`card-surface rounded-2xl p-4 border space-y-2.5 ${
                    isVoided
                      ? "border-rose-200 dark:border-rose-900/50 opacity-75"
                      : "border-slate-200 dark:border-slate-800"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-black text-sm flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-emerald-700 dark:text-emerald-300">
                          {inv.invoiceNumber}
                        </span>
                        <span className="text-xs font-bold">{inv.customerName}</span>
                        {inv.amendmentSummary && (
                          <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 text-[10px] font-extrabold">
                            {inv.amendmentSummary}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono">
                        {formatIsoToDmy(inv.date)} • إجمالي: {formatMoney(inv.totalAmount, inv.currency)} •
                        مدفوع: {formatMoney(inv.paidAmount, inv.currency)}
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                        isVoided
                          ? "bg-rose-100 text-rose-800"
                          : inv.status === "PAID"
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-sky-100 text-sky-800"
                      }`}
                    >
                      {inv.status}
                    </span>
                  </div>

                  {!isVoided && canMutatePostedBills && !readOnly && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => openActionModal("PARTIAL_RETURN", inv)}
                        className="px-2.5 py-1.5 rounded-xl border border-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200 font-extrabold inline-flex items-center gap-1"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>مرتجع جزئي</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openActionModal("EDIT_REISSUE", inv)}
                        className="px-2.5 py-1.5 rounded-xl border border-indigo-400 bg-indigo-50 dark:bg-indigo-950/30 text-indigo-800 dark:text-indigo-200 font-extrabold inline-flex items-center gap-1"
                      >
                        <FileEdit className="w-3.5 h-3.5" />
                        <span>تعديل (عكس + إصدار)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openActionModal("FULL_VOID", inv)}
                        className="px-2.5 py-1.5 rounded-xl bg-rose-600 text-white font-extrabold inline-flex items-center gap-1"
                      >
                        <Ban className="w-3.5 h-3.5" />
                        <span>استرداد وإلغاء كامل</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Section 3: Drafts Control (Direct Edit / Hard Delete Releasing Soft Holds) */}
      {activeSection === "drafts" && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {drafts.length === 0 ? (
            <div className="md:col-span-2 card-surface rounded-2xl p-8 border border-dashed border-slate-300 dark:border-slate-700 text-center text-slate-500">
              لا توجد مسودات بيع مباشر حالياً.
            </div>
          ) : (
            drafts.map((d) => (
              <div
                key={d.id}
                className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-black text-sm">
                      {d.ticketLabel}{" "}
                      <span className="font-mono text-xs text-slate-500">({d.invoiceNumber})</span>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {d.customerName} • {d.lines.length} أصناف •{" "}
                      <strong className="font-mono">{formatMoney(d.totalAmount, d.currency)}</strong>
                    </div>
                  </div>
                  {d.softHold.enabled && !d.softHold.releasedAt && (
                    <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[10px] font-extrabold">
                      حجز مبدئي نشط
                    </span>
                  )}
                </div>
                {!readOnly && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => onOpenDraftInComposer(d.id)}
                      className="px-3 py-1.5 rounded-xl border border-indigo-400 bg-indigo-50 text-indigo-800 font-extrabold inline-flex items-center gap-1"
                    >
                      <FilePlus2 className="w-3.5 h-3.5" />
                      <span>تعديل في البيع المباشر</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyKey === `del-draft-${d.id}`}
                      onClick={() => void handleDeleteDraft(d)}
                      className="px-3 py-1.5 rounded-xl bg-rose-600 text-white font-extrabold inline-flex items-center gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>حذف المسودة وفك الحجز</span>
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* Atomic After-Sale Action Modal */}
      {modalMode && targetInvoice && (
        <div className="fixed inset-0 z-50 bg-slate-950/65 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleExecuteModalAction}
            className="bg-white dark:bg-slate-900 rounded-2xl border border-indigo-400 max-w-xl w-full p-5 space-y-3 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <div className="font-black text-sm">
                {modalMode === "PARTIAL_RETURN"
                  ? `مرتجع جزئي واسترداد — ${targetInvoice.invoiceNumber}`
                  : modalMode === "FULL_VOID"
                    ? `استرداد وإلغاء كامل (عكس محاسبي) — ${targetInvoice.invoiceNumber}`
                    : `تعديل فاتورة مرحلة (عكس + إعادة إصدار) — ${targetInvoice.invoiceNumber}`}
              </div>
              <button type="button" onClick={() => setModalMode(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>

            {modalMode === "FULL_VOID" ? (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 text-rose-900 dark:text-rose-200 font-bold text-xs">
                سيتم عكس قيد الإيرادات وقيد تكلفة البضاعة المباعة وعكس كافة سندات القبض المرتبطة ({formatMoney(targetInvoice.paidAmount, targetInvoice.currency)}) وإعادة الكميات للمخزون (`RETURN_IN`) مع الاحتفاظ بسجل القيود المحاسبية بدون حذف.
              </div>
            ) : (
              <div className="space-y-2 max-h-56 overflow-y-auto">
                {modalLines.map((l, idx) => (
                  <div
                    key={idx}
                    className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 grid grid-cols-12 gap-2 items-center"
                  >
                    <div className="col-span-6">
                      <div className="font-bold truncate">{l.description}</div>
                      <div className="text-[10px] text-slate-500">
                        الأصلي: {fmtNum(l.maxQty)} {l.unitLabel}
                      </div>
                    </div>
                    <div className="col-span-3">
                      <label htmlFor={`fld-staffaftersalecontrolpanel-3-${idx}`} className="block text-[10px] text-slate-500">
                        {modalMode === "PARTIAL_RETURN" ? "كمية المرتجع" : "الكمية المعدّلة"}
                      </label>
                      <input id={`fld-staffaftersalecontrolpanel-3-${idx}`} name="fld_staffaftersalecontrolpanel_4" aria-label="قيمة رقمية / Number"
                        type="number"
                        min="0"
                        max={modalMode === "PARTIAL_RETURN" ? l.maxQty : undefined}
                        step="any"
                        value={l.quantity}
                        onChange={(e) =>
                          setModalLines((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, quantity: e.target.value } : row
                            )
                          )
                        }
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-mono font-bold text-center"
                      />
                    </div>
                    <div className="col-span-3">
                      <label htmlFor={`fld-staffaftersalecontrolpanel-5-${idx}`} className="block text-[10px] text-slate-500">السعر</label>
                      <input id={`fld-staffaftersalecontrolpanel-5-${idx}`} name="fld_staffaftersalecontrolpanel_6" aria-label="قيمة رقمية / Number"
                        type="number"
                        min="0"
                        step="any"
                        value={l.unitPrice}
                        disabled={modalMode === "PARTIAL_RETURN"}
                        onChange={(e) =>
                          setModalLines((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, unitPrice: e.target.value } : row
                            )
                          )
                        }
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-mono font-bold text-center disabled:opacity-70"
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {modalMode !== "FULL_VOID" && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="fld-staffaftersalecontrolpanel-7" className="block font-bold mb-1">
                    {modalMode === "PARTIAL_RETURN"
                      ? "المبلغ المسترد نقداً للعميل"
                      : "المبلغ المدفوع على الفاتورة المعدّلة"}
                  </label>
                  <input id="fld-staffaftersalecontrolpanel-7" name="fld_staffaftersalecontrolpanel_8" aria-label="قيمة رقمية / Number"
                    type="number"
                    min="0"
                    step="any"
                    value={modalCashInput}
                    onChange={(e) => setModalCashInput(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono font-bold"
                  />
                </div>
                <div>
                  <label htmlFor="fld-staffaftersalecontrolpanel-9" className="block font-bold mb-1">الخزينة / البنك</label>
                  <select id="fld-staffaftersalecontrolpanel-9" name="fld_staffaftersalecontrolpanel_10" aria-label="اختيار / Select"
                    value={modalTreasuryId}
                    onChange={(e) => setModalTreasuryId(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                  >
                    {treasuryAccounts.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.nameAr || t.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            <div>
              <label htmlFor="fld-staffaftersalecontrolpanel-11" className="block font-bold mb-1">سبب الإجراء (يُسجّل في سجل التدقيق) *</label>
              <input id="fld-staffaftersalecontrolpanel-11" name="fld_staffaftersalecontrolpanel_12" aria-label="مثال: استبدال صنف / مرتجع جزئي بموافقة المدير..."
                type="text"
                required
                value={modalReason}
                onChange={(e) => setModalReason(e.target.value)}
                placeholder="مثال: استبدال صنف / مرتجع جزئي بموافقة المدير..."
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-bold"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setModalMode(null)}
                className="px-3 py-2 rounded-xl border border-slate-300 font-bold"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={Boolean(busyKey)}
                className={`px-4 py-2 rounded-xl font-black text-white ${
                  modalMode === "FULL_VOID" ? "bg-rose-600" : "accent-bg"
                }`}
              >
                {busyKey ? "جاري الترحيل المحاسبي..." : "اعتماد وتنفيذ ذري"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
