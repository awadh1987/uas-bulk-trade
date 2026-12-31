"use client";

import { useId, useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  Boxes,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  EyeOff,
  Layers,
  Plus,
  RefreshCw,
  Send,
  ShoppingBag,
  Trash2,
} from "lucide-react";
import { fmtNum } from "@/lib/formulas";
import {
  resolveCommercialSubTabFromHash,
  type CommercialWorkspaceSubTab,
} from "@/lib/erpNavigation";
import { formatIsoToDmy, formatIsoToDmyTime, formatMoney, formatRefreshTimestamp } from "@/lib/uiFormatters";
import type { ClientCatalogBoardItemView } from "@/lib/clientPortal/portalTypes";
import { CommercialCatalogControlPanel } from "@/components/CommercialCatalogControlPanel";
import { CommercialCore2OpsPanel } from "@/components/CommercialCore2OpsPanel";
import { CatalogBulkDeleteModal } from "@/components/CatalogBulkDeleteModal";
import { ItemMediaControl } from "@/components/ItemMediaControl";
import {
  BulkRowCheckbox,
  BulkSelectMasterBar,
  StickyBulkActionBar,
  useBulkSelection,
} from "@/components/BulkSelectionActionBar";

interface CommercialRequestView {
  id: string;
  requestNumber: string;
  submissionType?: string;
  status: string;
  statusLabelAr: string;
  pickupLocation: string;
  totalEstimated: number;
  totalConfirmed: number;
  currency: string;
  linkedSalesRecordId?: string | null;
  linkedInvoiceId?: string | null;
  createdAtDisplay?: string;
  createdAt: string;
  clientAccount?: { fullName: string; phone: string } | null;
  lines: Array<{
    id: string;
    itemTitle: string;
    requestedQty: number;
    confirmedQty: number | null;
    displayUnitLabel: string;
    unitPrice: number;
    lineTotal: number;
    saleMode?: string;
  }>;
}

interface CommercialSectorWorkspaceProps {
  activeSubTab?: CommercialWorkspaceSubTab;
  onSubTabChange?: (subTab: CommercialWorkspaceSubTab) => void;
  onOpenPortalHub?: () => void;
  readOnly?: boolean;
  onRefreshState?: () => Promise<void>;
  onToast: (msg: string) => void;
}

const CATEGORY_LABELS_AR: Record<string, string> = {
  FOOD: "مواد غذائية",
  NON_FOOD: "بضائع غير غذائية",
  FUEL: "محروقات ووقود",
  GENERAL_COMMERCIAL: "تجارة عامة (جملة وتجزئة)",
};

export function CommercialSectorWorkspace({
  activeSubTab,
  onSubTabChange,
  onOpenPortalHub,
  readOnly = false,
  onRefreshState,
  onToast,
}: CommercialSectorWorkspaceProps) {
  const formUid = useId();
  const [internalSubTab, setInternalSubTab] = useState<CommercialWorkspaceSubTab>(() => {
    if (typeof window !== "undefined") {
      const stored = window.sessionStorage.getItem("uas_commercial_subtab");
      if (stored === "dispatch") {
        window.sessionStorage.setItem("uas_core2_subtab", "dispatch");
        window.sessionStorage.setItem("uas_commercial_subtab", "core2");
        return "core2";
      }
      return resolveCommercialSubTabFromHash(stored);
    }
    return "orders";
  });

  const subTab = activeSubTab ?? internalSubTab;

  const selectSubTab = useCallback(
    (next: CommercialWorkspaceSubTab) => {
      setInternalSubTab(next);
      if (typeof window !== "undefined") {
        try {
          window.sessionStorage.setItem("uas_commercial_subtab", next);
        } catch {
          // ignore storage restrictions
        }
        window.dispatchEvent(new CustomEvent("uas:commercial-subtab", { detail: next }));
      }
      onSubTabChange?.(next);
    },
    [onSubTabChange]
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (detail === "dispatch") {
        window.sessionStorage.setItem("uas_core2_subtab", "dispatch");
        window.dispatchEvent(new CustomEvent("uas:core2-subtab", { detail: "dispatch" }));
        setInternalSubTab("core2");
        return;
      }
      setInternalSubTab(resolveCommercialSubTabFromHash(detail));
    };
    window.addEventListener("uas:commercial-subtab", handler);
    return () => window.removeEventListener("uas:commercial-subtab", handler);
  }, []);
  const [loading, setLoading] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState("");
  const [commercialCatalog, setCommercialCatalog] = useState<ClientCatalogBoardItemView[]>([]);
  const [requests, setRequests] = useState<CommercialRequestView[]>([]);
  const [stockBucketCount, setStockBucketCount] = useState(0);
  const [dispatchCount, setDispatchCount] = useState(0);

  const [bulkBusy, setBulkBusy] = useState(false);

  const reqBulk = useBulkSelection(useMemo(() => requests.map((r) => r.id), [requests]));
  const catBulk = useBulkSelection(useMemo(() => commercialCatalog.map((c) => c.id), [commercialCatalog]));

  const loadCommercial = useCallback(async (manual = false) => {
    setLoading(true);
    try {
      const res = await fetch("/api/commercial/ops", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        commercialCatalog?: ClientCatalogBoardItemView[];
        requests?: CommercialRequestView[];
        stockBuckets?: unknown[];
        dispatches?: unknown[];
      };
      setCommercialCatalog(data.commercialCatalog || []);
      setRequests(data.requests || []);
      setStockBucketCount(Array.isArray(data.stockBuckets) ? data.stockBuckets.length : 0);
      setDispatchCount(Array.isArray(data.dispatches) ? data.dispatches.length : 0);
      setLastRefreshedAt(new Date().toISOString());
      if (manual) onToast("✅ تم تحديث عمليات القطاع التجاري والجملة والتجزئة");
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    if (subTab !== "orders" && subTab !== "catalog") return;
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadCommercial(false);
    });
    return () => {
      active = false;
    };
  }, [loadCommercial, subTab]);

  async function handleHandoffRequest(requestId: string, action: "CONFIRM" | "HANDOVER") {
    const res = await fetch("/api/portal-admin/requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId, action }),
    });
    const data = (await res.json()) as { message?: string; error?: string };
    onToast(res.ok ? data.message || "✅ تم الترحيل بنجاح" : data.error || "تعذر المعالجة");
    if (res.ok) {
      await Promise.all([loadCommercial(false), onRefreshState?.()]);
    }
  }

  async function handleBulkOrdersWorkflow(workflowAction: "CONFIRM" | "HANDOVER" | "ARCHIVE") {
    if (reqBulk.selectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await fetch("/api/portal-admin/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "BULK_WORKFLOW",
          workflowAction,
          requestIds: reqBulk.selectedIds,
        }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      onToast(res.ok ? data.message || "✅ تم التنفيذ الجماعي" : data.error || "تعذر التنفيذ");
      if (res.ok) {
        reqBulk.clearSelection();
        await Promise.all([loadCommercial(false), onRefreshState?.()]);
      }
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkCatalogPublish(publish: boolean) {
    if (catBulk.selectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await fetch("/api/portal-admin/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: publish ? "PUBLISH" : "UNPUBLISH",
          ids: catBulk.selectedIds,
          requireIds: true,
        }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      onToast(res.ok ? data.message || "✅ تم تحديث حالة النشر" : data.error || "تعذر التحديث");
      if (res.ok) {
        catBulk.clearSelection();
        await loadCommercial(false);
      }
    } finally {
      setBulkBusy(false);
    }
  }

  const [catBulkDeleteOpen, setCatBulkDeleteOpen] = useState(false);

  async function handleConfirmBulkCatalogDelete(referencedPolicy: "ARCHIVE" | "SKIP") {
    if (catBulk.selectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await fetch("/api/portal-admin/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "BULK_DELETE",
          ids: catBulk.selectedIds,
          referencedPolicy,
        }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      onToast(res.ok ? data.message || "✅ تم حذف المحدد بنجاح" : data.error || "تعذر الحذف");
      if (res.ok) {
        setCatBulkDeleteOpen(false);
        catBulk.clearSelection();
        await Promise.all([loadCommercial(false), onRefreshState?.()]);
      }
    } finally {
      setBulkBusy(false);
    }
  }

  if (subTab === "warehouse") {
    return (
      <section
        data-testid="commercial-screen-catalog-pricing"
        className="space-y-4 text-xs"
      >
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
              شاشة مستقلة لإدارة الأصناف، أسعار الجملة والتجزئة والوحدات، الاستيراد الجماعي غير المحدود، وربط الوسائط وأرصدة المستودعات.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => selectSubTab("orders")}
              className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              القطاع التجاري والطلبات
            </button>
            <button
              type="button"
              onClick={() => selectSubTab("core2")}
              className="px-3 py-1.5 rounded-xl border border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 font-bold hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
            >
              التجهيز والشحن
            </button>
          </div>
        </div>
        <CommercialCatalogControlPanel
          onRefreshParent={() => loadCommercial(false)}
          onToast={onToast}
        />
      </section>
    );
  }

  if (subTab === "core2") {
    return (
      <section
        data-testid="commercial-screen-core2"
        className="space-y-4 text-xs"
      >
        <div className="card-surface rounded-2xl p-4 border border-indigo-300/70 dark:border-indigo-800/60 bg-gradient-to-l from-indigo-50/70 via-white to-amber-50/40 dark:from-indigo-950/30 dark:via-slate-900 dark:to-slate-900 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Boxes className="w-5 h-5 text-indigo-600" />
              <h2 className="text-base font-black text-slate-900 dark:text-white">
                التجهيز والشحن والمرتجعات (Fulfillment &amp; Dispatch)
              </h2>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-300">
              شاشة العمليات التشغيلية المستقلة: فرز الطلبات، أوامر الشراء واستلام المستودع (<bdi dir="ltr">PO / GRN</bdi>)، التجهيز والصرف، رحلات التوصيل وإثبات التسليم (<bdi dir="ltr">POD</bdi>)، والمرتجعات.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => selectSubTab("orders")}
              className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              القطاع التجاري والطلبات
            </button>
            <button
              type="button"
              onClick={() => selectSubTab("warehouse")}
              className="px-3 py-1.5 rounded-xl border border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300 font-bold hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
            >
              الكتالوج والتسعير
            </button>
          </div>
        </div>
        <CommercialCore2OpsPanel onToast={onToast} onRefreshState={onRefreshState} />
      </section>
    );
  }

  return (
    <section data-testid="commercial-sector-workspace" className="space-y-5 text-xs">
      {/* Header Banner — Commercial Overview & Orders */}
      <div
        data-testid="commercial-screen-overview"
        className="card-surface rounded-2xl p-4 border border-amber-300/70 dark:border-amber-800/60 bg-gradient-to-l from-amber-50/70 via-white to-emerald-50/40 dark:from-amber-950/30 dark:via-slate-900 dark:to-slate-900 flex flex-wrap items-center justify-between gap-3"
      >
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <ShoppingBag className="w-5 h-5 text-amber-600" />
            <h2 className="text-base font-black text-slate-900 dark:text-white">
              القطاع التجاري — النظرة العامة والطلبات
            </h2>
          </div>
          <p className="text-[11px] text-slate-600 dark:text-slate-300">
            متابعة طلبات العملاء التجارية والكتالوج المنشور في البوابة مع الربط المرجعي للمبيعات، والوصول السريع إلى شاشتي الكتالوج والتسعير والتجهيز والشحن.
          </p>
          {lastRefreshedAt && (
            <div className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold">
              {formatRefreshTimestamp(lastRefreshedAt)}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onOpenPortalHub && (
            <button
              type="button"
              data-testid="commercial-goto-portal-hub"
              onClick={onOpenPortalHub}
              className="px-3 py-1.5 rounded-xl border border-emerald-400/70 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200 font-extrabold hover:bg-emerald-100 dark:hover:bg-emerald-950/50"
            >
              بوابة الطلبات والمحادثات الموحدة ←
            </button>
          )}
          <button
            type="button"
            onClick={() => selectSubTab("warehouse")}
            className="px-3 py-1.5 rounded-xl border border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300 font-bold hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
          >
            فتح الكتالوج والتسعير
          </button>
          <button
            type="button"
            onClick={() => selectSubTab("core2")}
            className="px-3 py-1.5 rounded-xl border border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 font-bold hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
          >
            فتح التجهيز والشحن
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadCommercial(true)}
            className="px-3 py-1.5 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>تحديث</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="card-surface rounded-2xl p-3.5 border border-slate-200 dark:border-slate-800">
          <div className="text-slate-500 font-bold">أصناف القطاع التجاري</div>
          <div className="text-lg font-black mt-1 tabular-nums">{commercialCatalog.length}</div>
        </div>
        <div className="card-surface rounded-2xl p-3.5 border border-slate-200 dark:border-slate-800">
          <div className="text-slate-500 font-bold">طلبات العملاء التجارية</div>
          <div className="text-lg font-black mt-1 text-emerald-600 tabular-nums">{requests.length}</div>
        </div>
        <div className="card-surface rounded-2xl p-3.5 border border-slate-200 dark:border-slate-800">
          <div className="text-slate-500 font-bold">أرصدة المخزون بالمستودعات</div>
          <div className="text-lg font-black mt-1 text-indigo-600 tabular-nums">{stockBucketCount}</div>
          <div className="text-[10px] text-slate-400 mt-0.5">سجلات أرصدة (Stock Balances — ليست أصنافاً مكررة)</div>
        </div>
        <div className="card-surface rounded-2xl p-3.5 border border-slate-200 dark:border-slate-800">
          <div className="text-slate-500 font-bold">رحلات التجهيز والتوصيل</div>
          <div className="text-lg font-black mt-1 text-amber-600 tabular-nums">{dispatchCount}</div>
        </div>
      </div>

      {/* Commercial Overview Sub-Tabs (Orders vs Published Client Catalog Board) */}
      <div className="flex flex-wrap gap-1.5">
        {[
          { id: "orders" as const, label: `طلبات القطاع التجاري (${requests.length})`, Icon: ClipboardCheck },
          { id: "catalog" as const, label: `الكتالوج المنشور للعملاء (${commercialCatalog.length})`, Icon: Layers },
        ].map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => selectSubTab(id)}
            className={`px-3.5 py-2 rounded-xl font-extrabold inline-flex items-center gap-1.5 transition ${subTab === id
              ? "accent-bg shadow-sm"
              : "card-surface border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              }`}
          >
            <Icon className="w-3.5 h-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* 1. Core 1 Commercial Requests Triage & Sales Handoff */}
      {subTab === "orders" && (
        <div className="space-y-3">
          {onOpenPortalHub && (
            <div
              data-testid="commercial-orders-single-source-banner"
              className="card-surface rounded-2xl p-3.5 border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/40 dark:bg-emerald-950/20 flex flex-wrap items-center justify-between gap-2"
            >
              <p className="text-[11px] font-bold text-emerald-900 dark:text-emerald-200">
                المصدر الموحد لطلبات بوابة العملاء والمحادثات والتسجيلات وإيصالات السداد هو <strong>بوابة الطلبات والمحادثات</strong> (/sales/portal). تعرض هذه القائمة ملخصاً تشغيلياً سريعاً للقطاع التجاري فقط.
              </p>
              <button
                type="button"
                onClick={onOpenPortalHub}
                className="px-3 py-1.5 rounded-xl accent-bg font-extrabold shrink-0"
              >
                فتح بوابة الطلبات والمحادثات ←
              </button>
            </div>
          )}
          {requests.length > 0 && (
            <BulkSelectMasterBar
              visibleCount={requests.length}
              selectedCount={reqBulk.selectedCount}
              allVisibleSelected={reqBulk.allVisibleSelected}
              someVisibleSelected={reqBulk.someVisibleSelected}
              onToggleAllVisible={reqBulk.toggleAllVisible}
              onClearSelection={reqBulk.clearSelection}
              itemLabelPlural="طلب"
              testIdPrefix="commercial-orders"
            />
          )}
          {requests.length === 0 ? (
            <div className="card-surface rounded-2xl p-6 text-center text-slate-500">
              لا توجد طلبات تجارية واردة من بوابة العملاء حتى الآن. عند إرسال عميل لطلب عبر تبويب القطاع التجاري في البوابة، سيظهر هنا فوراً.
            </div>
          ) : (
            requests.map((r) => (
              <div
                key={r.id}
                className={`card-surface rounded-2xl p-4 border space-y-2.5 transition ${reqBulk.isSelected(r.id)
                  ? "border-emerald-500 ring-1 ring-emerald-500/30"
                  : "border-slate-200 dark:border-slate-700"
                  }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <BulkRowCheckbox
                      rowId={r.id}
                      label={`الطلب ${r.requestNumber}`}
                      checked={reqBulk.isSelected(r.id)}
                      onToggle={reqBulk.toggleOne}
                      uidPrefix={`${formUid}-ord`}
                    />
                    <span className="font-mono font-black px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                      <bdi dir="ltr">{r.requestNumber}</bdi>
                    </span>
                    <span className="font-extrabold">{r.clientAccount?.fullName || "عميل"}</span>
                    <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold text-[10px]">
                      {r.submissionType === "client_goods_registration"
                        ? "تسجيل بضاعة / طلب حر"
                        : "طلب من الكتالوج"}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold text-[10px]">
                      {r.statusLabelAr}
                    </span>
                    <span className="text-slate-500">استلام من: <strong>{r.pickupLocation}</strong></span>
                    <span className="font-mono text-slate-400 inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      <bdi dir="ltr">{r.createdAtDisplay || formatIsoToDmyTime(r.createdAt)}</bdi>
                    </span>
                  </div>
                  <div className="font-black text-emerald-700 dark:text-emerald-300">
                    {formatMoney(r.totalConfirmed > 0 ? r.totalConfirmed : r.totalEstimated, r.currency)}
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {r.lines.map((l) => (
                    <span
                      key={l.id}
                      className="px-2.5 py-1 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700"
                    >
                      {l.itemTitle}: <strong>{fmtNum(l.confirmedQty ?? l.requestedQty)}</strong> {l.displayUnitLabel} × {fmtNum(l.unitPrice)} ={" "}
                      <strong className="text-emerald-700 dark:text-emerald-300">{fmtNum(l.lineTotal)}</strong>
                    </span>
                  ))}
                </div>

                {!readOnly && r.status !== "COMPLETED" && r.status !== "CANCELLED" && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void handleHandoffRequest(r.id, "CONFIRM")}
                      className="px-3 py-1.5 rounded-xl bg-indigo-600 text-white font-bold"
                    >
                      {r.linkedSalesRecordId ? "تم فتح أمر البيع (مرتبط)" : "اعتماد وفتح أمر بيع"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleHandoffRequest(r.id, "HANDOVER")}
                      className="px-3 py-1.5 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>إتمام التسليم والترحيل للمحاسبة + الإشعارات</span>
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
          <StickyBulkActionBar
            selectedCount={reqBulk.selectedCount}
            onClearSelection={reqBulk.clearSelection}
            busy={bulkBusy}
            itemLabelPlural="طلب"
            actions={[
              {
                id: "ord-confirm",
                label: "اعتماد المحدد",
                tone: "secondary",
                icon: <ClipboardCheck className="w-3.5 h-3.5" />,
                onClick: () => handleBulkOrdersWorkflow("CONFIRM"),
              },
              {
                id: "ord-handover",
                label: "إتمام التسليم والفوترة للمحدد",
                tone: "primary",
                icon: <CheckCircle2 className="w-3.5 h-3.5" />,
                onClick: () => handleBulkOrdersWorkflow("HANDOVER"),
              },
              {
                id: "ord-archive",
                label: "أرشفة المحدد",
                tone: "warning",
                icon: <Archive className="w-3.5 h-3.5" />,
                onClick: () => handleBulkOrdersWorkflow("ARCHIVE"),
              },
            ]}
          />
        </div>
      )}

      {/* 2. Published Portal Catalog View (Single Source of Truth -> CommercialCatalogControlPanel / ItemUnitConversion) */}
      {subTab === "catalog" && (
        <div className="space-y-4">
          <div
            data-testid="catalog-single-source-banner"
            className="card-surface rounded-2xl p-4 border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/40 dark:bg-emerald-950/20 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="space-y-0.5">
              <div className="font-black text-xs text-emerald-900 dark:text-emerald-200">
                مصدر الحقيقة الوحيد للكتالوج والتسعير (جملة / تجزئة عبر ItemUnitConversion)
              </div>
              <p className="text-[11px] text-emerald-800/80 dark:text-emerald-300/80">
                تم توحيد إضافة الأصناف وتعديل أسعار الجملة والتجزئة ومعاملات الوحدات والاستيراد الجماعي داخل لوحة إدارة الأصناف والمستودعات؛ تعكس البطاقات أدناه ما هو منشور حالياً لبوابة العملاء.
              </p>
            </div>
            {!readOnly && (
              <button
                type="button"
                data-testid="catalog-open-canonical-editor-btn"
                onClick={() => selectSubTab("warehouse")}
                className="px-3.5 py-2 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1.5 shadow-sm shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>إضافة / تعديل الأصناف والتسعير الموحد</span>
              </button>
            )}
          </div>

          <BulkSelectMasterBar
            visibleCount={commercialCatalog.length}
            selectedCount={catBulk.selectedCount}
            allVisibleSelected={catBulk.allVisibleSelected}
            someVisibleSelected={catBulk.someVisibleSelected}
            onToggleAllVisible={catBulk.toggleAllVisible}
            onClearSelection={catBulk.clearSelection}
            itemLabelPlural="صنف"
            testIdPrefix="commercial-catalog"
          />

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {commercialCatalog.map((item) => (
              <div
                key={item.id}
                className={`card-surface rounded-2xl p-3.5 border flex items-center justify-between gap-2 transition ${catBulk.isSelected(item.id)
                  ? "border-emerald-500 ring-1 ring-emerald-500/30"
                  : "border-slate-200 dark:border-slate-700"
                  }`}
              >
                <div className="flex items-start gap-2.5">
                  <div className="pt-1">
                    <BulkRowCheckbox
                      rowId={item.id}
                      label={item.titleAr}
                      checked={catBulk.isSelected(item.id)}
                      onToggle={catBulk.toggleOne}
                      uidPrefix={`${formUid}-cat`}
                    />
                  </div>
                  <ItemMediaControl
                    size="md"
                    boardItemId={item.id}
                    itemId={item.inventoryItemId}
                    imageUrl={item.imageUrl}
                    mediaGallery={item.mediaGallery}
                    shortVideoUrl={item.shortVideoUrl}
                    videoPosterUrl={item.videoPosterUrl}
                    videoDurationSec={item.videoDurationSec}
                    itemName={item.titleAr}
                    sku={item.sku}
                    categoryLabel={CATEGORY_LABELS_AR[item.categoryGroup || "GENERAL_COMMERCIAL"] || item.categoryLabel}
                    unitLabel={item.displayUnitLabel}
                    stockLabel={`المتبقي: ${item.remainingQty ?? "مفتوح"}`}
                    priceLabel={`${formatMoney(item.unitPrice, item.currency)} / ${item.displayUnitLabel}`}
                    canUpload={!readOnly}
                    onImageUpdated={(url) => {
                      setCommercialCatalog((prev) =>
                        prev.map((c) => (c.id === item.id ? { ...c, imageUrl: url } : c))
                      );
                    }}
                    onToast={onToast}
                  />
                  <div className="space-y-1">
                    <div className="font-black text-sm">{item.titleAr}</div>
                    <div className="flex flex-wrap gap-1.5 text-[10px]">
                      <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold">
                        {CATEGORY_LABELS_AR[item.categoryGroup || "GENERAL_COMMERCIAL"] || item.categoryLabel}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-sky-100 text-sky-800 font-mono font-bold">
                        المتبقي: {item.remainingQty ?? "مفتوح"}
                      </span>
                      {item.producerCompany && (
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold">
                          {item.producerCompany}
                        </span>
                      )}
                      {item.countryOfOrigin && (
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          {item.countryOfOrigin}
                        </span>
                      )}
                      {item.expiryDate && (
                        <span className="px-2 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950 text-rose-700 dark:text-rose-300 font-mono">
                          انتهاء: <bdi dir="ltr">{formatIsoToDmy(item.expiryDate)}</bdi>
                        </span>
                      )}
                      {Number(item.taxRate || 0) > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-mono">
                          ضريبة {item.taxRate}%
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="text-left space-y-1">
                  <div className="font-black text-emerald-700 dark:text-emerald-300">
                    {formatMoney(item.unitPrice, item.currency)} / {item.displayUnitLabel}
                  </div>
                  {Number(item.partialUnitPrice || 0) > 0 && (
                    <div className="text-[10px] text-indigo-600 dark:text-indigo-300 font-bold">
                      تجزئة: {formatMoney(Number(item.partialUnitPrice), item.currency)} / {item.partialUnitLabel || "قطعة"}
                    </div>
                  )}
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={() => selectSubTab("warehouse")}
                      className="text-[10px] font-bold text-slate-500 hover:text-emerald-600 underline"
                    >
                      تعديل التسعير والوحدات ←
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <StickyBulkActionBar
            selectedCount={catBulk.selectedCount}
            onClearSelection={catBulk.clearSelection}
            busy={bulkBusy}
            itemLabelPlural="صنف"
            actions={[
              {
                id: "cat-pub",
                label: "نشر المحدد للعملاء",
                tone: "primary",
                icon: <Send className="w-3.5 h-3.5" />,
                onClick: () => handleBulkCatalogPublish(true),
              },
              {
                id: "cat-unpub",
                label: "إيقاف النشر للمحدد",
                tone: "warning",
                icon: <EyeOff className="w-3.5 h-3.5" />,
                onClick: () => handleBulkCatalogPublish(false),
              },
              {
                id: "cat-delete",
                label: "حذف المحدد",
                tone: "danger",
                icon: <Trash2 className="w-3.5 h-3.5" />,
                testId: "commercial-catalog-bulk-delete-btn",
                onClick: () => setCatBulkDeleteOpen(true),
              },
            ]}
          />

          <CatalogBulkDeleteModal
            open={catBulkDeleteOpen}
            onClose={() => setCatBulkDeleteOpen(false)}
            items={commercialCatalog
              .filter((i) => catBulk.selectedSet.has(i.id))
              .map((i) => ({ id: i.id, sku: i.sku, nameAr: i.titleAr }))}
            loading={bulkBusy}
            onConfirm={handleConfirmBulkCatalogDelete}
          />
        </div>
      )}
    </section>
  );
}
