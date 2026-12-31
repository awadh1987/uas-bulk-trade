"use client";

import { useId, useMemo, useState } from "react";
import {
  Archive,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  CornerUpLeft,
  Eye,
  EyeOff,
  FolderOpen,
  Link2,
  MessageSquare,
  Plus,
  Save,
  Search,
  Trash2,
  XCircle,
} from "lucide-react";
import { SvgAvatar } from "@/components/SvgAvatar";
import { StaffPortalThreadsSection } from "@/components/portal-admin/StaffPortalThreadsSection";
import { ActionOverflowMenu } from "@/components/ActionOverflowMenu";
import {
  BulkRowCheckbox,
  BulkSelectMasterBar,
  StickyBulkActionBar,
  useBulkSelection,
} from "@/components/BulkSelectionActionBar";
import {
  DEFAULT_RETURN_EDIT_PERMISSIONS,
  RETURN_EDIT_PERMISSION_LABELS_AR,
  type ReturnEditPermissions,
} from "@/lib/clientPortal/portalPolicy";
import { computeSaleTotals, fmtNum } from "@/lib/formulas";
import { formatIsoToDmyTime, formatMoney } from "@/lib/uiFormatters";
import { groupRequestsByClientAndMonth } from "@/lib/clientPortal/requestGrouping";
import { filterOutSyntheticTestRecords, isSyntheticTestRecord } from "@/lib/testRecordHygiene";
import { getSectorUnitOptions } from "@/lib/sectorTerminology";
import type { TenantFormConfig } from "@/lib/clientPortal/portalConfig";
import type { PaymentPaginationMeta } from "@/components/client-portal/ClientPaymentsSection";
import {
  portalStatusBadgeLabel,
  type StaffRequestItem,
  type StaffRequestLineItem,
  type UnifiedClientOption,
} from "@/components/portal-admin/sections/portalAdminTypes";

export interface PortalOrdersThreadsSectionProps {
  activeSection: "threads" | "requests";
  threadTargetOrderId: string | null;
  setThreadTargetOrderId: (v: string | null) => void;
  setSection: (s: "threads" | "requests" | "registrations" | "payments") => void;
  visibleRequests: StaffRequestItem[];
  unifiedClients: UnifiedClientOption[];
  projects: Array<{ id: string; code: string; nameAr: string }>;
  treasuries: Array<{ id: string; code: string; nameAr: string }>;
  formCfg: TenantFormConfig | null;
  hideTestRecords: boolean;
  setHideTestRecords: (v: boolean) => void;
  hiddenRequestsCount: number;
  requestsSearchInput: string;
  setRequestsSearchInput: (v: string) => void;
  setRequestsPage: (fn: (p: number) => number) => void;
  requestsPagination: PaymentPaginationMeta;
  loadAll: (manual?: boolean) => Promise<void>;
  onRefreshState?: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function PortalOrdersThreadsSection({
  activeSection,
  threadTargetOrderId,
  setThreadTargetOrderId,
  setSection,
  visibleRequests,
  unifiedClients,
  projects,
  treasuries,
  formCfg,
  hideTestRecords,
  setHideTestRecords,
  hiddenRequestsCount,
  requestsSearchInput,
  setRequestsSearchInput,
  setRequestsPage,
  requestsPagination,
  loadAll,
  onRefreshState,
  onToast,
}: Readonly<PortalOrdersThreadsSectionProps>) {
  const formUid = useId();
  const [reqReturnPerms, setReqReturnPerms] = useState<Record<string, Partial<ReturnEditPermissions>>>({});

  const [bulkReqBusy, setBulkReqBusy] = useState(false);
  const [reqViewMode, setReqViewMode] = useState<"directories" | "flat">("directories");
  const [selectedClientDir, setSelectedClientDir] = useState<string>("ALL");
  const [selectedMonthDir, setSelectedMonthDir] = useState<string>("ALL");
  const [sectorFilter, setSectorFilter] = useState<"ALL" | "COMMERCIAL">("COMMERCIAL");
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({});

  const [lineTitleEdits, setLineTitleEdits] = useState<Record<string, string>>({});
  const [lineUnitEdits, setLineUnitEdits] = useState<Record<string, string>>({});
  const [lineCustomUnitEdits, setLineCustomUnitEdits] = useState<Record<string, string>>({});
  const [lineQtyEdits, setLineQtyEdits] = useState<Record<string, string>>({});
  const [linePriceEdits, setLinePriceEdits] = useState<Record<string, string>>({});
  const [addedLinesByReq, setAddedLinesByReq] = useState<Record<string, StaffRequestLineItem[]>>({});
  const [removedLineIds, setRemovedLineIds] = useState<Record<string, boolean>>({});
  const [postHandoverEditIds, setPostHandoverEditIds] = useState<Record<string, boolean>>({});
  const [reqPickupLocationEdits, setReqPickupLocationEdits] = useState<Record<string, string>>({});
  const [reqCustomPickupEdits, setReqCustomPickupEdits] = useState<Record<string, string>>({});
  const [reqPickupNotesEdits, setReqPickupNotesEdits] = useState<Record<string, string>>({});
  const [reqReviewerRemarks, setReqReviewerRemarks] = useState<Record<string, string>>({});
  const [reqTreasuryChoice, setReqTreasuryChoice] = useState<Record<string, string>>({});
  const [reqPaidNow, setReqPaidNow] = useState<Record<string, string>>({});
  const [reqReserveFlag, setReqReserveFlag] = useState<Record<string, boolean>>({});


  async function handleRequestAction(
    reqItem: StaffRequestItem,
    action: "CONFIRM" | "MARK_READY" | "HANDOVER" | "AMEND" | "RETURN_TO_CLIENT" | "REJECT" | "CANCEL"
  ) {
    const extraLines = addedLinesByReq[reqItem.id] || [];
    const existingLinePayloads = reqItem.lines.map((l) => {
      const nextUnitCode = lineUnitEdits[l.id] || l.unitCode || "CARTON";
      const nextCustomUnit =
        lineCustomUnitEdits[l.id] !== undefined
          ? lineCustomUnitEdits[l.id]
          : l.customUnitLabel || "";
      const unitOpt = formCfg?.unitOptions.find((u) => u.code === nextUnitCode);
      return {
        id: l.id,
        itemId: l.itemId,
        itemTitle:
          lineTitleEdits[l.id] !== undefined ? lineTitleEdits[l.id].trim() : l.itemTitle,
        confirmedQty:
          lineQtyEdits[l.id] !== undefined
            ? Number(lineQtyEdits[l.id])
            : Number(l.confirmedQty ?? l.requestedQty),
        unitCode: nextUnitCode,
        unitLabel:
          nextUnitCode === "OTHER"
            ? nextCustomUnit.trim() || "أخرى"
            : unitOpt?.labelAr || l.unitLabel || l.displayUnitLabel,
        customUnitLabel: nextUnitCode === "OTHER" ? nextCustomUnit.trim() : null,
        unitPrice:
          linePriceEdits[l.id] !== undefined ? Number(linePriceEdits[l.id]) : Number(l.unitPrice || 0),
        remove: Boolean(removedLineIds[l.id]),
      };
    });

    const addedPayloads = extraLines
      .filter((xl) => !removedLineIds[xl.id] && (lineTitleEdits[xl.id] ?? xl.itemTitle).trim())
      .map((xl) => {
        const nextUnitCode = lineUnitEdits[xl.id] || xl.unitCode || "CARTON";
        const nextCustomUnit =
          lineCustomUnitEdits[xl.id] !== undefined
            ? lineCustomUnitEdits[xl.id]
            : xl.customUnitLabel || "";
        const unitOpt = formCfg?.unitOptions.find((u) => u.code === nextUnitCode);
        return {
          itemTitle: (lineTitleEdits[xl.id] ?? xl.itemTitle).trim(),
          confirmedQty:
            lineQtyEdits[xl.id] !== undefined
              ? Number(lineQtyEdits[xl.id])
              : Number(xl.confirmedQty ?? xl.requestedQty ?? 1),
          unitCode: nextUnitCode,
          unitLabel:
            nextUnitCode === "OTHER"
              ? nextCustomUnit.trim() || "أخرى"
              : unitOpt?.labelAr || "كرتون",
          customUnitLabel: nextUnitCode === "OTHER" ? nextCustomUnit.trim() : null,
          unitPrice:
            linePriceEdits[xl.id] !== undefined ? Number(linePriceEdits[xl.id]) : Number(xl.unitPrice || 0),
        };
      });

    const editedPickupLoc = reqPickupLocationEdits[reqItem.id];
    const pickupOpt = formCfg?.pickupOptions.find((p) => p.labelAr === editedPickupLoc || p.code === editedPickupLoc);
    const isOtherPickup =
      editedPickupLoc === "__OTHER__" ||
      editedPickupLoc === "أخرى" ||
      pickupOpt?.type === "OTHER";

    const res = await fetch("/api/portal-admin/requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: reqItem.id,
        action,
        projectId: (reqItem.projectId || projects[0]?.id || "") || undefined,
        treasuryId: reqTreasuryChoice[reqItem.id] || treasuries[0]?.id,
        immediatePaidAmount:
          reqPaidNow[reqItem.id] !== undefined
            ? Number(reqPaidNow[reqItem.id] || 0)
            : Number(reqItem.creditPaidPlanned || 0),
        reserveStock: reqReserveFlag[reqItem.id] ?? reqItem.reserveStock,
        pickupType: isOtherPickup ? "OTHER" : pickupOpt?.type || reqItem.pickupType,
        pickupLocation:
          editedPickupLoc !== undefined
            ? isOtherPickup
              ? "أخرى"
              : pickupOpt?.labelAr || editedPickupLoc
            : reqItem.pickupLocation,
        customPickupLocation: isOtherPickup
          ? reqCustomPickupEdits[reqItem.id] || ""
          : undefined,
        pickupNotes:
          reqPickupNotesEdits[reqItem.id] !== undefined
            ? reqPickupNotesEdits[reqItem.id]
            : reqItem.pickupNotes,
        reviewerRemarks:
          reqReviewerRemarks[reqItem.id] !== undefined
            ? reqReviewerRemarks[reqItem.id]
            : undefined,
        returnEditPermissions:
          action === "RETURN_TO_CLIENT"
            ? { ...DEFAULT_RETURN_EDIT_PERMISSIONS, ...(reqReturnPerms[reqItem.id] || {}) }
            : undefined,
        lines: [...existingLinePayloads, ...addedPayloads],
      }),
    });
    const data = (await res.json()) as { message?: string; error?: string };
    if (!res.ok) {
      onToast(data.error || "تعذر معالجة طلب العميل");
      return;
    }
    setAddedLinesByReq((prev) => ({ ...prev, [reqItem.id]: [] }));
    if (reqItem.status === "COMPLETED" && action === "AMEND") {
      setPostHandoverEditIds((prev) => ({ ...prev, [reqItem.id]: false }));
    }
    onToast(data.message || "✅ تم تحديث الطلب بنجاح");
    await Promise.all([loadAll(false), onRefreshState?.()]);
  }


  async function handleStaffRequestLifecycle(
    reqItem: StaffRequestItem,
    action: "ARCHIVE" | "UNARCHIVE" | "HIDE" | "UNHIDE" | "DELETE"
  ) {
    const res = await fetch("/api/portal-admin/requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: reqItem.id, action }),
    });
    const data = (await res.json()) as { message?: string; error?: string };
    if (!res.ok) {
      onToast(data.error || "تعذر تنفيذ الإجراء على الطلب");
      return;
    }
    onToast(data.message || "✅ تم تحديث الطلب بنجاح");
    await Promise.all([loadAll(false), onRefreshState?.()]);
  }

  async function handleStaffBulkHide(useSelectedOnly: boolean) {
    const requestIds = useSelectedOnly ? selectedReqIds : undefined;
    setBulkReqBusy(true);
    try {
      const res = await fetch("/api/portal-admin/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "BULK_HIDE",
          ...(requestIds && requestIds.length > 0 ? { requestIds } : {}),
          includeArchived: true,
        }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) {
        onToast(data.error || "تعذر تنفيذ الإخفاء الجماعي");
        return;
      }
      clearReqSelection();
      onToast(data.message || "✅ تم الإخفاء الجماعي بنجاح");
      await loadAll(false);
    } finally {
      setBulkReqBusy(false);
    }
  }

  async function handleStaffBulkWorkflow(
    workflowAction: "CONFIRM" | "MARK_READY" | "HANDOVER" | "ARCHIVE"
  ) {
    if (selectedReqIds.length === 0) return;
    setBulkReqBusy(true);
    try {
      const res = await fetch("/api/portal-admin/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "BULK_WORKFLOW",
          workflowAction,
          requestIds: selectedReqIds,
          projectId: projects[0]?.id || undefined,
          treasuryId: treasuries[0]?.id || undefined,
        }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      onToast(res.ok ? data.message || "✅ تم تنفيذ الإجراء الجماعي" : data.error || "تعذر تنفيذ الإجراء الجماعي");
      if (res.ok) {
        clearReqSelection();
        await Promise.all([loadAll(false), onRefreshState?.()]);
      }
    } finally {
      setBulkReqBusy(false);
    }
  }


  const sectorScopedRequests = useMemo(
    () =>
      sectorFilter === "ALL"
        ? visibleRequests
        : visibleRequests.filter(
            (r) => (r.sectorType || "COMMERCIAL").toUpperCase() === sectorFilter
          ),
    [visibleRequests, sectorFilter]
  );

  const groupedRequestsData = useMemo(
    () => groupRequestsByClientAndMonth(sectorScopedRequests),
    [sectorScopedRequests]
  );

  const unifiedClientOptions = useMemo(() => {
    const visibleUnified = filterOutSyntheticTestRecords(
      unifiedClients.map((u) => ({
        ...u,
        name: u.fullName,
        code: u.customerCode || "",
      })),
      hideTestRecords
    ).visible;

    const reqCountByKey = new Map<string, number>();
    for (const opt of groupedRequestsData.clientOptions) {
      reqCountByKey.set(opt.clientKey, opt.count);
    }

    const seenKeys = new Set<string>();
    const merged: Array<{
      clientKey: string;
      clientName: string;
      clientPhone: string;
      accountCode: string | null;
      customerCode: string | null;
      customerId: string | null;
      portalAccountId: string | null;
      portalStatus: string | null;
      creditLimit: number;
      count: number;
      needsSync: boolean;
    }> = [];

    for (const u of visibleUnified) {
      seenKeys.add(u.clientKey);
      merged.push({
        clientKey: u.clientKey,
        clientName: u.fullName,
        clientPhone: u.phone,
        accountCode: u.accountCode,
        customerCode: u.customerCode,
        customerId: u.customerId,
        portalAccountId: u.portalAccountId,
        portalStatus: u.portalStatus,
        creditLimit: u.creditLimit,
        count: reqCountByKey.get(u.clientKey) ?? u.orderCount,
        needsSync: u.needsSync,
      });
    }

    for (const opt of groupedRequestsData.clientOptions) {
      if (seenKeys.has(opt.clientKey)) continue;
      merged.push({
        clientKey: opt.clientKey,
        clientName: opt.clientName,
        clientPhone: opt.clientPhone,
        accountCode: null,
        customerCode: null,
        customerId: null,
        portalAccountId: opt.clientKey.startsWith("name:") ? null : opt.clientKey,
        portalStatus: "ACTIVE",
        creditLimit: 0,
        count: opt.count,
        needsSync: true,
      });
    }

    return merged;
  }, [unifiedClients, groupedRequestsData.clientOptions, hideTestRecords]);

  const selectedUnifiedClient = useMemo(
    () =>
      selectedClientDir === "ALL"
        ? null
        : unifiedClientOptions.find((c) => c.clientKey === selectedClientDir) || null,
    [selectedClientDir, unifiedClientOptions]
  );

  const filteredDirectories = useMemo(
    () =>
      groupedRequestsData.directories
        .filter((d) => selectedClientDir === "ALL" || d.clientKey === selectedClientDir)
        .map((d) => ({
          ...d,
          months: d.months.filter(
            (m) => selectedMonthDir === "ALL" || m.monthKey === selectedMonthDir
          ),
        }))
        .filter((d) => d.months.length > 0),
    [groupedRequestsData, selectedClientDir, selectedMonthDir]
  );

  const filteredFlatRequests = useMemo(
    () => filteredDirectories.flatMap((d) => d.months.flatMap((m) => m.requests)),
    [filteredDirectories]
  );

  const {
    selectedIds: selectedReqIds,
    selectedCount: selectedReqCount,
    allVisibleSelected: allReqSelected,
    someVisibleSelected: someReqSelected,
    isSelected: isReqSelected,
    toggleOne: toggleReqOne,
    toggleAllVisible: toggleAllReqVisible,
    clearSelection: clearReqSelection,
  } = useBulkSelection(useMemo(() => filteredFlatRequests.map((r) => r.id), [filteredFlatRequests]));

  const [syncBusyKey, setSyncBusyKey] = useState<string | null>(null);
  async function handleSyncUnifiedClient(target: {
    key: string;
    customerId?: string | null;
    clientAccountId?: string | null;
    name: string;
    phone: string;
  }) {
    setSyncBusyKey(target.key);
    try {
      const res = await fetch("/api/portal-admin/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "SYNC_CUSTOMER_LINK",
          customerId: target.customerId || undefined,
          clientAccountId: target.clientAccountId || undefined,
        }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) {
        onToast(data.error || "تعذر مزامنة ربط العميل");
        return;
      }
      onToast(data.message || "✅ تم ربط ومزامنة حساب العميل بنجاح");
      await Promise.all([loadAll(false), onRefreshState?.()]);
    } finally {
      setSyncBusyKey(null);
    }
  }

  return (
    <>
      {activeSection === "threads" && (
        <StaffPortalThreadsSection
          initialOrderId={threadTargetOrderId}
          onConsumedInitialOrderId={() => setThreadTargetOrderId(null)}
          onToast={onToast}
          onCreatedOrderOrReturn={async () => {
            await loadAll(false);
            if (onRefreshState) await onRefreshState();
          }}
        />
      )}

      {/* SECTION 1: INCOMING REQUESTS, CLIENT MONTHLY DIRECTORIES, AMENDMENTS, RETURN LOOP & HANDOVER */}
      {activeSection === "requests" && (() => {
        const grouped = groupedRequestsData;

        const renderStaffRequestCard = (r: StaffRequestItem) => {
          const combinedLines = [...r.lines, ...(addedLinesByReq[r.id] || [])].filter(
            (l) => !removedLineIds[l.id]
          );
          const liveLines = combinedLines.map((l) => {
            const q =
              lineQtyEdits[l.id] !== undefined
                ? Math.max(0, Number(lineQtyEdits[l.id]) || 0)
                : Math.max(0, Number(l.confirmedQty ?? l.requestedQty ?? 0));
            const p =
              linePriceEdits[l.id] !== undefined
                ? Math.max(0, Number(linePriceEdits[l.id]) || 0)
                : Math.max(0, Number(l.unitPrice || 0));
            const { totalAmount } = computeSaleTotals(q, p, 0);
            return { line: l, qty: q, price: p, total: totalAmount };
          });
          const liveOrderTotal = liveLines.reduce((s, x) => s + x.total, 0);
          const livePaid =
            reqPaidNow[r.id] !== undefined
              ? Math.max(0, Number(reqPaidNow[r.id]) || 0)
              : Number(r.creditPaidPlanned || 0);
          const { debitReceivable: liveDebit } = computeSaleTotals(liveOrderTotal, 1, livePaid);
          const activeSalesLink = r.linkedSalesRecordId || r.linkedSaleId || r.linkedDraftId;
          const isPostHandoverEditing = Boolean(postHandoverEditIds[r.id]);
          const isLockedTerminal =
            r.status === "REJECTED" ||
            r.status === "CANCELLED" ||
            (r.status === "COMPLETED" && !isPostHandoverEditing);
          const currentPickupChoice =
            reqPickupLocationEdits[r.id] !== undefined
              ? reqPickupLocationEdits[r.id]
              : formCfg?.pickupOptions.some((o) => o.labelAr === r.pickupLocation && o.type !== "OTHER")
                ? r.pickupLocation
                : "__OTHER__";
          const isTestRec = isSyntheticTestRecord(r);

          const canStaffArchiveHide =
            r.canArchiveOrHide ??
            (["COMPLETED", "CANCELLED", "REJECTED"].includes(r.status) || Boolean(r.isArchived));
          const canStaffSafeDelete =
            r.canSafelyDelete ??
            (["CANCELLED", "REJECTED", "PENDING_REVIEW", "RETURNED_TO_CLIENT"].includes(r.status) &&
              !r.reserveStock &&
              !r.linkedSalesRecordId &&
              !r.linkedSaleId &&
              !r.linkedInvoiceId);

          return (
            <div
              key={r.id}
              data-testid={`staff-portal-request-${r.id}`}
              className="p-4 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <BulkRowCheckbox
                    rowId={r.id}
                    label={`الطلب ${r.requestNumber}`}
                    checked={isReqSelected(r.id)}
                    onToggle={toggleReqOne}
                    uidPrefix={`${formUid}-req`}
                    testId={`staff-req-check-${r.id}`}
                  />
                  <span className="font-mono font-black px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                    <bdi dir="ltr">{r.requestNumber}</bdi>
                  </span>
                  <SvgAvatar
                    char={r.clientAccount?.avatarChar || (r.clientAccount?.fullName || "ع").charAt(0)}
                    avatarUrl={r.clientAccount?.avatarUrl}
                    color={r.clientAccount?.avatarColor || "#059669"}
                    size={24}
                    alt={r.clientAccount?.fullName || "عميل"}
                  />
                  <span className="font-extrabold text-sm">{r.clientAccount?.fullName || "عميل"}</span>
                  <bdi dir="ltr" className="font-mono text-slate-500">{r.clientAccount?.phone}</bdi>
                  <span
                    className={`px-2 py-0.5 rounded-full font-bold ${r.status === "RETURNED_TO_CLIENT"
                      ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200"
                      : "bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-200"
                      }`}
                  >
                    {r.statusLabelAr}
                  </span>
                  {r.clientResponseStatus === "PENDING_STAFF_APPROVAL" && (
                    <span
                      data-testid={`staff-awaiting-approval-${r.id}`}
                      className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200 text-[10px] font-black"
                    >
                      بانتظار اعتماد الموظف
                    </span>
                  )}
                  {r.revisionNumber && r.revisionNumber > 1 && (
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-[10px] font-bold">
                      مراجعة #{r.revisionNumber}
                    </span>
                  )}
                  {activeSalesLink && (
                    <span className="px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-200 font-bold font-mono text-[10px]">
                      مرتبط بالمبيعات (<bdi dir="ltr">{activeSalesLink.slice(0, 8)}</bdi>)
                    </span>
                  )}
                  {isTestRec && (
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 text-[10px] font-bold">
                      اختباري
                    </span>
                  )}
                  {r.isArchived && (
                    <span className="px-2 py-0.5 rounded-full bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[10px] font-bold">
                      مؤرشف
                    </span>
                  )}
                  {r.isHiddenByStaff && (
                    <span className="px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-200 text-[10px] font-bold">
                      مخفي
                    </span>
                  )}
                  <span className="text-slate-500">• استلام من: <strong>{r.pickupLocation}</strong></span>
                  <span className="font-mono text-slate-500 inline-flex items-center gap-1">
                    <Clock className="w-3 h-3" />
                    <bdi dir="ltr">{r.createdAtDisplay || formatIsoToDmyTime(r.createdAt)}</bdi>
                  </span>
                  {r.handedOverAt && (
                    <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-300">
                      تسليم: <bdi dir="ltr">{r.handedOverAtDisplay || formatIsoToDmyTime(r.handedOverAt)}</bdi>
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-black text-emerald-700 dark:text-emerald-300">
                    الإجمالي: {formatMoney(liveOrderTotal)}
                  </span>
                  <button
                    type="button"
                    data-testid={`staff-open-thread-${r.id}`}
                    onClick={() => {
                      setThreadTargetOrderId(r.id);
                      setSection("threads");
                    }}
                    className="px-2.5 py-1 rounded-xl border border-indigo-400 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 font-bold text-[11px] inline-flex items-center gap-1"
                  >
                    <MessageSquare className="w-3 h-3" />
                    <span>المحادثة والمرفقات</span>
                  </button>
                  {r.status === "COMPLETED" && (
                    <button
                      type="button"
                      data-testid={`staff-toggle-post-amend-${r.id}`}
                      onClick={() =>
                        setPostHandoverEditIds((prev) => ({ ...prev, [r.id]: !prev[r.id] }))
                      }
                      className={`px-2.5 py-1 rounded-xl border text-[11px] font-bold ${isPostHandoverEditing
                        ? "border-amber-500 bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-200"
                        : "border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                        }`}
                    >
                      {isPostHandoverEditing ? "إلغاء تعديل التسليم" : "تعديل ما بعد التسليم"}
                    </button>
                  )}
                  <ActionOverflowMenu
                    size="xs"
                    align="end"
                    items={[
                      {
                        id: "add-line",
                        label: "إضافة صنف جديد للطلب",
                        icon: <Plus className="w-3.5 h-3.5" />,
                        hidden: isLockedTerminal,
                        onClick: () =>
                          setAddedLinesByReq((prev) => ({
                            ...prev,
                            [r.id]: [
                              ...(prev[r.id] || []),
                              {
                                id: `new-${Date.now()}`,
                                itemId: null,
                                itemTitle: "",
                                requestedQty: 1,
                                confirmedQty: 1,
                                unitCode: "CARTON",
                                unitLabel: "كرتون",
                                displayUnitLabel: "كرتون",
                                unitPrice: 0,
                                lineTotal: 0,
                                isNew: true,
                              },
                            ],
                          })),
                      },
                      {
                        id: "archive-staff",
                        label: r.isArchived ? "إلغاء الأرشفة" : "أرشفة الطلب",
                        icon: <Archive className="w-3.5 h-3.5" />,
                        hidden: !canStaffArchiveHide,
                        onClick: () =>
                          handleStaffRequestLifecycle(r, r.isArchived ? "UNARCHIVE" : "ARCHIVE"),
                      },
                      {
                        id: "hide-staff",
                        label: r.isHiddenByStaff ? "إظهار الطلب" : "إخفاء الطلب",
                        icon: r.isHiddenByStaff ? (
                          <Eye className="w-3.5 h-3.5" />
                        ) : (
                          <EyeOff className="w-3.5 h-3.5" />
                        ),
                        hidden: !canStaffArchiveHide,
                        onClick: () =>
                          handleStaffRequestLifecycle(r, r.isHiddenByStaff ? "UNHIDE" : "HIDE"),
                      },
                      {
                        id: "reject",
                        label: "رفض الطلب",
                        icon: <XCircle className="w-3.5 h-3.5" />,
                        tone: "danger",
                        dividerBefore: true,
                        hidden: isLockedTerminal || r.status === "COMPLETED",
                        confirmTitle: `رفض الطلب (${r.requestNumber})`,
                        confirmMessage: "هل تريد رفض هذا الطلب نهائياً؟",
                        onClick: () => handleRequestAction(r, "REJECT"),
                      },
                      {
                        id: "cancel",
                        label: "إلغاء الطلب",
                        icon: <XCircle className="w-3.5 h-3.5" />,
                        tone: "danger",
                        hidden: isLockedTerminal || r.status === "COMPLETED",
                        confirmTitle: `إلغاء الطلب (${r.requestNumber})`,
                        confirmMessage: "هل تريد إلغاء هذا الطلب؟",
                        onClick: () => handleRequestAction(r, "CANCEL"),
                      },
                      {
                        id: "delete-staff-safe",
                        label: "حذف نهائي (لغير المرحّل/الملغى فقط)",
                        icon: <Trash2 className="w-3.5 h-3.5" />,
                        tone: "danger",
                        hidden: !canStaffSafeDelete,
                        confirmTitle: `حذف الطلب (${r.requestNumber})`,
                        confirmMessage: "سيتم حذف الطلب غير المرحّل دون التأثير على أي قيود محاسبية. هل تريد المتابعة؟",
                        onClick: () => handleStaffRequestLifecycle(r, "DELETE"),
                      },
                    ]}
                  />
                </div>
              </div>

              {/* Staff Before/After Diff & Client Response Feedback */}
              {(r.clientResponseNote || (r.amendmentDiff && r.amendmentDiff.length > 0)) && (
                <div className="p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 space-y-1.5 text-[11px]">
                  {r.reviewerRemarks && (
                    <div>
                      <strong>ملاحظات المراجع:</strong> {r.reviewerRemarks}
                    </div>
                  )}
                  {r.clientResponseNote && (
                    <div className="font-bold text-indigo-800 dark:text-indigo-200">
                      رد العميل ({r.clientResponseStatus === "CLIENT_APPROVED" ? "موافق" : "رد / ملاحظة"}):{" "}
                      {r.clientResponseNote}
                    </div>
                  )}
                  {r.amendmentDiff && r.amendmentDiff.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 pt-1">
                      {r.amendmentDiff.map((d, idx) => (
                        <div
                          key={`${d.field}-${idx}`}
                          className="px-2 py-1 rounded bg-white/80 dark:bg-slate-900/70 border border-amber-200/70"
                        >
                          <span className="font-bold">{d.labelAr}: </span>
                          <span className="line-through text-rose-600 mx-1">{d.before}</span>
                          <span>←</span>
                          <strong className="text-emerald-700 dark:text-emerald-300 mx-1">{d.after}</strong>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Pickup Location Amendment Bar */}
              {!isLockedTerminal && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/40">
                  <div>
                    <label htmlFor={`${formUid}-req-${r.id}-f1`} className="block font-bold mb-1">تعديل الاستلام من:</label>
                    <select id={`${formUid}-req-${r.id}-f1`} name={`select_field_1_${r.id}`}
                      value={currentPickupChoice}
                      onChange={(e) =>
                        setReqPickupLocationEdits((prev) => ({ ...prev, [r.id]: e.target.value }))
                      }
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-bold"
                    >
                      {(formCfg?.pickupOptions || [])
                        .filter((p) => p.type !== "OTHER")
                        .map((p) => (
                          <option key={p.code} value={p.labelAr}>
                            {p.labelAr}
                          </option>
                        ))}
                      <option value="__OTHER__">أخرى / موقع مخصص</option>
                    </select>
                    {currentPickupChoice === "__OTHER__" && (
                      <input id={`${formUid}-req-${r.id}-f12`} name={`text_field_12_${r.id}`} aria-label="اكتب موقع الاستلام"
                        type="text"
                        value={
                          reqCustomPickupEdits[r.id] !== undefined
                            ? reqCustomPickupEdits[r.id]
                            : r.pickupLocation
                        }
                        onChange={(e) =>
                          setReqCustomPickupEdits((prev) => ({ ...prev, [r.id]: e.target.value }))
                        }
                        placeholder="اكتب موقع الاستلام..."
                        className="mt-1 w-full rounded-lg border border-emerald-400 bg-white dark:bg-slate-900 px-2 py-1"
                      />
                    )}
                  </div>
                  <div>
                    <label htmlFor={`${formUid}-req-${r.id}-f2`} className="block font-bold mb-1">تعديل ملاحظات الاستلام</label>
                    <input id={`${formUid}-req-${r.id}-f2`} name={`text_field_2_${r.id}`}
                      type="text"
                      value={
                        reqPickupNotesEdits[r.id] !== undefined
                          ? reqPickupNotesEdits[r.id]
                          : r.pickupNotes || ""
                      }
                      onChange={(e) =>
                        setReqPickupNotesEdits((prev) => ({ ...prev, [r.id]: e.target.value }))
                      }
                      placeholder="ملاحظات التسليم..."
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1"
                    />
                  </div>
                  <div>
                    <label htmlFor={`${formUid}-req-${r.id}-f3`} className="block font-bold mb-1">ملاحظات المراجع للعميل (عند الإعادة)</label>
                    <input id={`${formUid}-req-${r.id}-f3`} name={`text_field_3_${r.id}`}
                      type="text"
                      data-testid={`staff-reviewer-remarks-${r.id}`}
                      value={
                        reqReviewerRemarks[r.id] !== undefined
                          ? reqReviewerRemarks[r.id]
                          : r.reviewerRemarks || ""
                      }
                      onChange={(e) =>
                        setReqReviewerRemarks((prev) => ({ ...prev, [r.id]: e.target.value }))
                      }
                      placeholder="سبب التعديل أو ملاحظات للعميل..."
                      className="w-full rounded-lg border border-amber-400 bg-white dark:bg-slate-900 px-2 py-1"
                    />
                  </div>
                  <div className="sm:col-span-2" data-testid={`staff-return-permissions-${r.id}`}>
                    <div className="block font-bold mb-1">صلاحيات تعديل الطلب عند الإعادة للعميل</div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1">
                      {(Object.keys(RETURN_EDIT_PERMISSION_LABELS_AR) as Array<keyof ReturnEditPermissions>).map((key, __idx0) => (
                        <label key={key} className="inline-flex items-center gap-1.5 font-semibold">
                          <input id={`${formUid}-req-${r.id}-f13-${__idx0}`} name={`checkbox_field_13_${r.id}_${__idx0}`}
                            type="checkbox"
                            checked={(reqReturnPerms[r.id]?.[key] ?? DEFAULT_RETURN_EDIT_PERMISSIONS[key]) === true}
                            onChange={(e) =>
                              setReqReturnPerms((prev) => ({
                                ...prev,
                                [r.id]: { ...(prev[r.id] || {}), [key]: e.target.checked },
                              }))
                            }
                          />
                          {RETURN_EDIT_PERMISSION_LABELS_AR[key]}
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Line Items Editable by Staff (including title, unit/أخرى, qty, price, remove) */}
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right border-collapse">
                  <thead>
                    <tr className="border-b bg-slate-50 dark:bg-slate-800/60">
                      <th className="p-2">الصنف</th>
                      <th className="p-2">الوحدة</th>
                      <th className="p-2">المطلوب</th>
                      <th className="p-2">المؤكد</th>
                      <th className="p-2">سعر الوحدة (ريال)</th>
                      <th className="p-2">الإجمالي (P×Q)</th>
                      {!isLockedTerminal && <th className="p-2">حذف</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                    {liveLines.map(({ line: l, total }, __idx0) => {
                      const unitVal = lineUnitEdits[l.id] || l.unitCode || "CARTON";
                      return (
                        <tr key={l.id}>
                          <td className="p-2 font-bold">
                            {isLockedTerminal ? (
                              l.itemTitle
                            ) : (
                              <input id={`${formUid}-req-${r.id}-f14-${__idx0}`} name={`text_field_14_${r.id}_${__idx0}`} aria-label="اسم الصنف"
                                type="text"
                                value={lineTitleEdits[l.id] ?? l.itemTitle}
                                onChange={(e) =>
                                  setLineTitleEdits((prev) => ({ ...prev, [l.id]: e.target.value }))
                                }
                                placeholder="اسم الصنف..."
                                className="w-40 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-bold"
                              />
                            )}
                          </td>
                          <td className="p-2 space-y-1">
                            {isLockedTerminal ? (
                              l.displayUnitLabel
                            ) : (
                              <>
                                <select id={`${formUid}-req-${r.id}-f15-${__idx0}`} name={`select_field_15_${r.id}_${__idx0}`} aria-label="اختيار قيمة"
                                  value={unitVal}
                                  onChange={(e) =>
                                    setLineUnitEdits((prev) => ({ ...prev, [l.id]: e.target.value }))
                                  }
                                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-bold"
                                >
                                  {getSectorUnitOptions(
                                    formCfg?.unitOptions || [],
                                    "COMMERCIAL"
                                  ).map((u) => (
                                    <option key={u.code} value={u.code}>
                                      {u.labelAr}
                                    </option>
                                  ))}
                                </select>
                                {unitVal === "OTHER" && (
                                  <input id={`${formUid}-req-${r.id}-f16-${__idx0}`} name={`text_field_16_${r.id}_${__idx0}`} aria-label="اخرى:"
                                    type="text"
                                    value={lineCustomUnitEdits[l.id] ?? (l.customUnitLabel || "")}
                                    onChange={(e) =>
                                      setLineCustomUnitEdits((prev) => ({
                                        ...prev,
                                        [l.id]: e.target.value,
                                      }))
                                    }
                                    placeholder="اخرى: ..."
                                    className="w-24 rounded-lg border border-emerald-400 px-2 py-0.5 bg-transparent"
                                  />
                                )}
                              </>
                            )}
                          </td>
                          <td className="p-2 font-mono">{fmtNum(l.requestedQty)}</td>
                          <td className="p-2">
                            <input id={`${formUid}-req-${r.id}-f17-${__idx0}`} name={`number_field_17_${r.id}_${__idx0}`} aria-label="إدخال قيمة رقمية"
                              type="number"
                              step="any"
                              disabled={isLockedTerminal}
                              value={lineQtyEdits[l.id] ?? String(l.confirmedQty ?? l.requestedQty)}
                              onChange={(e) =>
                                setLineQtyEdits((prev) => ({ ...prev, [l.id]: e.target.value }))
                              }
                              className="w-20 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-mono"
                            />
                          </td>
                          <td className="p-2">
                            <input id={`${formUid}-req-${r.id}-f18-${__idx0}`} name={`number_field_18_${r.id}_${__idx0}`} aria-label="إدخال قيمة رقمية"
                              type="number"
                              step="any"
                              disabled={isLockedTerminal}
                              value={linePriceEdits[l.id] ?? String(l.unitPrice || 0)}
                              onChange={(e) =>
                                setLinePriceEdits((prev) => ({ ...prev, [l.id]: e.target.value }))
                              }
                              className="w-24 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-mono"
                            />
                          </td>
                          <td className="p-2 font-mono font-extrabold text-emerald-700 dark:text-emerald-300">
                            {formatMoney(total)}
                          </td>
                          {!isLockedTerminal && (
                            <td className="p-2">
                              {liveLines.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setRemovedLineIds((prev) => ({ ...prev, [l.id]: true }))
                                  }
                                  className="text-rose-600 p-1 rounded hover:bg-rose-50 dark:hover:bg-rose-950/30"
                                  title="إزالة السطر"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {!isLockedTerminal && (
                <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-slate-50 dark:bg-slate-800/50 rounded-xl px-3 py-2">
                    <span>الإجمالي (= P×Q): <strong className="text-slate-900 dark:text-white">{formatMoney(liveOrderTotal)}</strong></span>
                    <span>دائن (مقبوض نقد/بنك): <strong className="text-emerald-700 dark:text-emerald-300">{formatMoney(livePaid)}</strong></span>
                    <span>مدين (متبقي آجل): <strong className="text-rose-600 dark:text-rose-400">{formatMoney(liveDebit)}</strong></span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <select id={`${formUid}-req-${r.id}-f20`} name={`select_field_20_${r.id}`} aria-label="اختيار قيمة"
                        value={reqTreasuryChoice[r.id] || treasuries[0]?.id || ""}
                        onChange={(e) =>
                          setReqTreasuryChoice((prev) => ({ ...prev, [r.id]: e.target.value }))
                        }
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-bold"
                      >
                        {treasuries.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.nameAr}
                          </option>
                        ))}
                      </select>
                      <input id={`${formUid}-req-${r.id}-f21`} name={`number_field_21_${r.id}`} aria-label="دائن / مدفوع الآن"
                        type="number"
                        step="any"
                        min="0"
                        placeholder="دائن / مدفوع الآن"
                        value={reqPaidNow[r.id] ?? (r.creditPaidPlanned ? String(r.creditPaidPlanned) : "")}
                        onChange={(e) =>
                          setReqPaidNow((prev) => ({ ...prev, [r.id]: e.target.value }))
                        }
                        className="w-36 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-mono"
                      />
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input id={`${formUid}-req-${r.id}-f22`} name={`checkbox_field_22_${r.id}`}
                          type="checkbox"
                          checked={reqReserveFlag[r.id] ?? r.reserveStock}
                          onChange={(e) =>
                            setReqReserveFlag((prev) => ({ ...prev, [r.id]: e.target.checked }))
                          }
                        />
                        <span>حجز المخزون</span>
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {r.status === "COMPLETED" ? (
                        <button
                          type="button"
                          data-testid={`staff-save-post-amend-${r.id}`}
                          onClick={() => void handleRequestAction(r, "AMEND")}
                          className="px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-extrabold inline-flex items-center gap-1"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>حفظ تعديل الفاتورة والمبيعات (دون تكرار)</span>
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            data-testid={`staff-save-amend-${r.id}`}
                            onClick={() => void handleRequestAction(r, "AMEND")}
                            className="px-3 py-1.5 rounded-xl border border-indigo-400 text-indigo-700 dark:text-indigo-300 font-bold inline-flex items-center gap-1"
                          >
                            <Save className="w-3.5 h-3.5" />
                            <span>حفظ التعديل</span>
                          </button>
                          <button
                            type="button"
                            data-testid={`staff-return-client-${r.id}`}
                            onClick={() => void handleRequestAction(r, "RETURN_TO_CLIENT")}
                            className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-extrabold inline-flex items-center gap-1"
                          >
                            <CornerUpLeft className="w-3.5 h-3.5" />
                            <span>إعادة للعميل للموافقة</span>
                          </button>
                          {(r.status === "PENDING_REVIEW" || r.status === "RETURNED_TO_CLIENT" || r.status === "CONFIRMED") && (
                            <button
                              type="button"
                              onClick={() => void handleRequestAction(r, "CONFIRM")}
                              className="px-3 py-1.5 rounded-xl bg-indigo-600 text-white font-bold inline-flex items-center gap-1"
                            >
                              <ClipboardCheck className="w-3.5 h-3.5" />
                              <span>{r.linkedSalesRecordId ? "حفظ وتحديث أمر البيع" : "اعتماد وفتح أمر بيع"}</span>
                            </button>
                          )}
                          {(r.status === "PENDING_REVIEW" || r.status === "CONFIRMED") && (
                            <button
                              type="button"
                              onClick={() => void handleRequestAction(r, "MARK_READY")}
                              className="px-3 py-1.5 rounded-xl border border-amber-500 text-amber-700 dark:text-amber-300 font-bold"
                            >
                              جاهز للاستلام
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleRequestAction(r, "HANDOVER")}
                            className="px-3 py-1.5 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>إتمام التسليم (تم الاستلام + فاتورة)</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        };

        return (
          <div className="space-y-3">
            {/* Client Monthly Directory Filter & Navigation Bar */}
            <div className="p-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2" />
                  <input id={`${formUid}-f23`} name="text_field_23" aria-label="بحث برقم الطلب أو اسم العميل"
                    type="text"
                    value={requestsSearchInput}
                    onChange={(e) => setRequestsSearchInput(e.target.value)}
                    placeholder="بحث برقم الطلب أو اسم العميل..."
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pr-8 pl-3 py-1.5"
                  />
                </div>
                <select id={`${formUid}-f24`} name="staff-dir-client-filter" aria-label="اختيار قيمة"
                  data-testid="staff-dir-client-filter"
                  value={selectedClientDir}
                  onChange={(e) => setSelectedClientDir(e.target.value)}
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                >
                  <option value="ALL">جميع العملاء ({unifiedClientOptions.length})</option>
                  {unifiedClientOptions.map((c) => (
                    <option key={c.clientKey} value={c.clientKey}>
                      {c.clientName}
                      {c.accountCode ? ` · COA ${c.accountCode}` : ""}
                      {` · ${portalStatusBadgeLabel(c.portalStatus)} (${c.count})`}
                    </option>
                  ))}
                </select>
                <select id={`${formUid}-f25`} name="staff-dir-month-filter" aria-label="اختيار قيمة"
                  data-testid="staff-dir-month-filter"
                  value={selectedMonthDir}
                  onChange={(e) => setSelectedMonthDir(e.target.value)}
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                >
                  <option value="ALL">جميع الأشهر / السنوات</option>
                  {grouped.monthOptions.map((m) => (
                    <option key={m.monthKey} value={m.monthKey}>
                      {m.monthLabelAr} ({m.count})
                    </option>
                  ))}
                </select>
                <select id={`${formUid}-f26`} name="select_field_26" aria-label="اختيار قيمة"
                  value={sectorFilter}
                  onChange={(e) =>
                    setSectorFilter(e.target.value as "ALL" | "COMMERCIAL")
                  }
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                >
                  <option value="COMMERCIAL">القطاع التجاري</option>
                  <option value="ALL">جميع الطلبات</option>
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setReqViewMode("directories")}
                  className={`px-2.5 py-1.5 rounded-xl font-bold inline-flex items-center gap-1 ${reqViewMode === "directories"
                    ? "accent-bg"
                    : "border border-slate-300 dark:border-slate-700"
                    }`}
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>مجلدات العميل / الشهر</span>
                </button>
                <button
                  type="button"
                  onClick={() => setReqViewMode("flat")}
                  className={`px-2.5 py-1.5 rounded-xl font-bold ${reqViewMode === "flat"
                    ? "accent-bg"
                    : "border border-slate-300 dark:border-slate-700"
                    }`}
                >
                  قائمة مسطحة
                </button>
              </div>
            </div>

            {/* Unified Client Strip (shows all ERP + Portal clients including 0-order clients) */}
            {unifiedClientOptions.length > 0 && (
              <div
                data-testid="unified-portal-clients-strip"
                className="flex flex-wrap items-center gap-1.5 px-1"
              >
                <span className="text-[11px] font-extrabold text-slate-500 ml-1">
                  دليل العملاء الموحد ({unifiedClientOptions.length}):
                </span>
                {unifiedClientOptions.map((uc) => {
                  const isActiveChip = selectedClientDir === uc.clientKey;
                  const statusTone =
                    uc.portalStatus === "ACTIVE"
                      ? "bg-emerald-500"
                      : uc.portalStatus === "PENDING_APPROVAL"
                        ? "bg-amber-500"
                        : "bg-slate-400";
                  return (
                    <button
                      key={uc.clientKey}
                      type="button"
                      data-testid={`unified-client-chip-${uc.accountCode || uc.clientKey}`}
                      onClick={() =>
                        setSelectedClientDir((prev) =>
                          prev === uc.clientKey ? "ALL" : uc.clientKey
                        )
                      }
                      className={`px-2.5 py-1 rounded-xl border text-[11px] font-bold inline-flex items-center gap-1.5 transition ${
                        isActiveChip
                          ? "accent-bg border-transparent shadow-sm"
                          : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800"
                      }`}
                    >
                      <span className={`w-2 h-2 rounded-full ${statusTone}`} />
                      <span>{uc.clientName}</span>
                      {uc.accountCode && (
                        <span
                          className={`font-mono text-[10px] px-1.5 py-0.5 rounded ${
                            isActiveChip
                              ? "bg-white/20"
                              : "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300"
                          }`}
                        >
                          COA {uc.accountCode}
                        </span>
                      )}
                      <span
                        className={`text-[10px] ${
                          isActiveChip ? "opacity-90" : "text-slate-500"
                        }`}
                      >
                        ({uc.count} طلب)
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <BulkSelectMasterBar
              visibleCount={filteredFlatRequests.length}
              selectedCount={selectedReqCount}
              allVisibleSelected={allReqSelected}
              someVisibleSelected={someReqSelected}
              onToggleAllVisible={toggleAllReqVisible}
              onClearSelection={clearReqSelection}
              itemLabelPlural="طلب"
              testIdPrefix="staff-requests"
            />

            {filteredFlatRequests.length === 0 ? (
              <div className="p-6 rounded-2xl bg-slate-50 dark:bg-slate-800/40 text-center text-slate-500 space-y-2.5">
                {selectedUnifiedClient ? (
                  <div className="max-w-lg mx-auto p-4 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-right space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-black text-sm text-slate-900 dark:text-slate-100">
                          {selectedUnifiedClient.clientName}
                        </span>
                        {selectedUnifiedClient.accountCode && (
                          <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-bold">
                            COA {selectedUnifiedClient.accountCode}
                          </span>
                        )}
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                            selectedUnifiedClient.portalStatus === "ACTIVE"
                              ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200"
                              : selectedUnifiedClient.portalStatus === "PENDING_APPROVAL"
                                ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200"
                                : "bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200"
                          }`}
                        >
                          {portalStatusBadgeLabel(selectedUnifiedClient.portalStatus)}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedClientDir("ALL")}
                        className="text-[11px] font-bold text-emerald-600 hover:underline"
                      >
                        عرض جميع العملاء
                      </button>
                    </div>
                    <div className="text-[11px] text-slate-500 flex flex-wrap gap-3">
                      {selectedUnifiedClient.customerCode && (
                        <span className="font-mono">{selectedUnifiedClient.customerCode}</span>
                      )}
                      <span>
                        هاتف:{" "}
                        <bdi dir="ltr" className="font-mono font-bold">
                          {selectedUnifiedClient.clientPhone || "—"}
                        </bdi>
                      </span>
                      <span>
                        الحد الائتماني: {formatMoney(selectedUnifiedClient.creditLimit)}
                      </span>
                    </div>
                    <div className="text-xs text-slate-600 dark:text-slate-300 pt-1">
                      لا توجد طلبات بوابة واردة لهذا العميل حتى الآن (0 طلب).
                    </div>
                    {selectedUnifiedClient.needsSync && (
                      <div className="pt-1">
                        <button
                          type="button"
                          disabled={syncBusyKey === selectedUnifiedClient.clientKey}
                          onClick={() =>
                            void handleSyncUnifiedClient({
                              key: selectedUnifiedClient.clientKey,
                              customerId: selectedUnifiedClient.customerId,
                              clientAccountId: selectedUnifiedClient.portalAccountId,
                              name: selectedUnifiedClient.clientName,
                              phone: selectedUnifiedClient.clientPhone,
                            })
                          }
                          className="px-3 py-1.5 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1.5 disabled:opacity-50"
                        >
                          <Link2 className="w-3.5 h-3.5" />
                          <span>
                            {syncBusyKey === selectedUnifiedClient.clientKey
                              ? "جاري الربط والمزامنة..."
                              : "ربط / مزامنة حساب العميل"}
                          </span>
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div>لا توجد طلبات واردة من بوابة العملاء حالياً ضمن الفلتر النشط.</div>
                )}
                {hiddenRequestsCount > 0 && hideTestRecords && (
                  <button
                    type="button"
                    onClick={() => setHideTestRecords(false)}
                    className="px-3 py-1 rounded-xl border border-slate-300 dark:border-slate-700 font-bold text-[11px]"
                  >
                    عرض {hiddenRequestsCount} سجل اختباري مخفي
                  </button>
                )}
              </div>
            ) : reqViewMode === "flat" ? (
              filteredFlatRequests.map(renderStaffRequestCard)
            ) : (
              <div className="space-y-4">
                {filteredDirectories.map((clientDir) => {
                  const clientCollapsed = Boolean(collapsedDirs[`c:${clientDir.clientKey}`]);
                  return (
                    <div
                      key={clientDir.clientKey}
                      data-testid={`staff-client-directory-${clientDir.clientKey}`}
                      className="rounded-2xl border border-slate-200 dark:border-slate-700 overflow-hidden bg-slate-50/40 dark:bg-slate-900/40"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsedDirs((prev) => ({
                            ...prev,
                            [`c:${clientDir.clientKey}`]: !clientCollapsed,
                          }))
                        }
                        className="w-full p-3.5 flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 text-right hover:bg-slate-50 dark:hover:bg-slate-800/60"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <FolderOpen className="w-4 h-4 text-emerald-600" />
                          <span className="font-black text-sm">{clientDir.clientName}</span>
                          {clientDir.clientPhone && (
                            <bdi dir="ltr" className="font-mono text-slate-500">
                              {clientDir.clientPhone}
                            </bdi>
                          )}
                          <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200 font-bold text-[10px]">
                            {clientDir.totalRequests} طلب • {clientDir.openRequests} مفتوح
                          </span>
                        </div>
                        <span className="font-bold text-emerald-700 dark:text-emerald-300">
                          {formatMoney(clientDir.totalAmount)} • {clientCollapsed ? "فتح المجلد" : "طي"}
                        </span>
                      </button>

                      {!clientCollapsed && (
                        <div className="p-3 space-y-3">
                          {clientDir.months.map((monthDir) => {
                            const monthFolderKey = `m:${clientDir.clientKey}:${monthDir.monthKey}`;
                            const monthCollapsed = Boolean(collapsedDirs[monthFolderKey]);
                            return (
                              <div
                                key={monthFolderKey}
                                data-testid={`staff-month-folder-${clientDir.clientKey}-${monthDir.monthKey}`}
                                className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 overflow-hidden"
                              >
                                <button
                                  type="button"
                                  onClick={() =>
                                    setCollapsedDirs((prev) => ({
                                      ...prev,
                                      [monthFolderKey]: !monthCollapsed,
                                    }))
                                  }
                                  className="w-full px-3 py-2 flex flex-wrap items-center justify-between gap-2 bg-slate-100/80 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 font-extrabold text-[11px]"
                                >
                                  <span className="inline-flex items-center gap-1.5">
                                    <FolderOpen className="w-3.5 h-3.5 text-indigo-600" />
                                    <span>مجلد الشهر: {monthDir.monthLabelAr}</span>
                                    <span className="px-2 py-0.5 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-[10px]">
                                      {monthDir.requests.length}
                                    </span>
                                  </span>
                                  <span className="text-slate-500">
                                    {formatMoney(monthDir.totalAmount)} • {monthCollapsed ? "عرض الطلبات" : "إخفاء"}
                                  </span>
                                </button>
                                {!monthCollapsed && (
                                  <div className="p-2.5 space-y-2.5">
                                    {monthDir.requests.map(renderStaffRequestCard)}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <StickyBulkActionBar
              selectedCount={selectedReqCount}
              onClearSelection={clearReqSelection}
              busy={bulkReqBusy}
              itemLabelPlural="طلب"
              testId="staff-requests-sticky-bulk-bar"
              actions={[
                {
                  id: "bulk-confirm",
                  label: "اعتماد المحدد",
                  tone: "secondary",
                  icon: <ClipboardCheck className="w-3.5 h-3.5" />,
                  onClick: () => handleStaffBulkWorkflow("CONFIRM"),
                },
                {
                  id: "bulk-ready",
                  label: "جاهز للاستلام للمحدد",
                  tone: "secondary",
                  onClick: () => handleStaffBulkWorkflow("MARK_READY"),
                },
                {
                  id: "bulk-handover",
                  label: "إتمام التسليم والفوترة للمحدد",
                  tone: "primary",
                  icon: <CheckCircle2 className="w-3.5 h-3.5" />,
                  onClick: () => handleStaffBulkWorkflow("HANDOVER"),
                },
                {
                  id: "bulk-archive",
                  label: "أرشفة المحدد",
                  tone: "warning",
                  icon: <Archive className="w-3.5 h-3.5" />,
                  onClick: () => handleStaffBulkWorkflow("ARCHIVE"),
                },
                {
                  id: "bulk-hide",
                  label: "إخفاء المكتمل المحدد",
                  tone: "secondary",
                  icon: <EyeOff className="w-3.5 h-3.5" />,
                  onClick: () => handleStaffBulkHide(true),
                },
              ]}
            />
            {requestsPagination.totalPages > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <span className="text-[11px] text-slate-500">
                  صفحة {requestsPagination.page} من {requestsPagination.totalPages} (إجمالي {requestsPagination.total} طلب)
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={requestsPagination.page <= 1}
                    onClick={() => setRequestsPage((p) => Math.max(1, p - 1))}
                    className="px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold disabled:opacity-40"
                  >
                    السابق
                  </button>
                  <button
                    type="button"
                    disabled={!requestsPagination.hasMore}
                    onClick={() => setRequestsPage((p) => p + 1)}
                    className="px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold disabled:opacity-40"
                  >
                    التالي
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })()}

    </>
  );
}
