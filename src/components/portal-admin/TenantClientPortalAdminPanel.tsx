"use client";

import { useCallback, useEffect, useState } from "react";
import {
  CreditCard,
  Eye,
  EyeOff,
  Globe,
  MessageSquare,
  PackageCheck,
  RefreshCw,
  Settings,
  UserCheck,
  Wallet,
} from "lucide-react";
import { LiveStoreLauncher } from "@/components/marketplace/LiveStoreLauncher";
import { formatRefreshTimestamp } from "@/lib/uiFormatters";
import { filterOutSyntheticTestRecords } from "@/lib/testRecordHygiene";
import type { PaymentPaginationMeta } from "@/components/client-portal/ClientPaymentsSection";
import type { TenantFormConfig } from "@/lib/clientPortal/portalConfig";
import type { TenantWhatsAppSettingsPublic } from "@/lib/whatsapp/outboxService";
import type {
  AvailableCustomerOption,
  PortalAdminPanelMode,
  PortalAdminSectionId,
  StaffClientAccount,
  StaffRequestItem,
  TenantClientPortalAdminPanelProps,
  UnifiedClientOption,
  UnlinkedCustomerOption,
  WhatsAppDraftRecord,
} from "@/components/portal-admin/sections/portalAdminTypes";
import { PortalCatalogPublishSection } from "@/components/portal-admin/sections/PortalCatalogPublishSection";
import { PortalOrdersThreadsSection } from "@/components/portal-admin/sections/PortalOrdersThreadsSection";
import { PortalClientsRegistrationsSection } from "@/components/portal-admin/sections/PortalClientsRegistrationsSection";
import { PortalPaymentsChannelsSection } from "@/components/portal-admin/sections/PortalPaymentsChannelsSection";

export type { PortalAdminSectionId, PortalAdminPanelMode };

export function TenantClientPortalAdminPanel({
  initialSection = "requests",
  mode = "full_admin",
  canManageSettings = true,
  onOpenFullPortalAdmin,
  staffSignature,
  onRefreshState,
  onToast,
}: TenantClientPortalAdminPanelProps) {
  const isSalesDesk = mode === "sales_desk";
  const [section, setSection] = useState<PortalAdminSectionId>(() => {
    if (isSalesDesk) {
      return initialSection === "payments" || initialSection === "whatsapp" || initialSection === "threads"
        ? initialSection
        : "requests";
    }
    if (typeof window !== "undefined") {
      const pending = window.sessionStorage.getItem("uas_portal_admin_section");
      if (
        pending === "registrations" ||
        pending === "requests" ||
        pending === "threads" ||
        pending === "catalog" ||
        pending === "payments" ||
        pending === "payment_channels" ||
        pending === "whatsapp" ||
        pending === "accounts" ||
        pending === "settings"
      ) {
        if ((pending === "settings" || pending === "payment_channels") && !canManageSettings) {
          return "requests";
        }
        return pending;
      }
    }
    return initialSection;
  });

  const activeSection: PortalAdminSectionId = isSalesDesk
    ? section === "payments" || section === "whatsapp" || section === "threads"
      ? section
      : "requests"
    : !canManageSettings && (section === "settings" || section === "payment_channels")
      ? "requests"
      : section;

  const [threadTargetOrderId, setThreadTargetOrderId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState("");
  const [hideTestRecords, setHideTestRecords] = useState(true);
  const [showHiddenStaffRequests] = useState(false);

  const [clientsSearchInput, setClientsSearchInput] = useState("");
  const [clientsDebouncedSearch, setClientsDebouncedSearch] = useState("");
  const [clientsPage, setClientsPage] = useState(1);
  const [clientsPagination, setClientsPagination] = useState<PaymentPaginationMeta>({
    page: 1,
    pageSize: 50,
    total: 0,
    totalPages: 1,
    hasMore: false,
  });

  const [requestsSearchInput, setRequestsSearchInput] = useState("");
  const [requestsDebouncedSearch, setRequestsDebouncedSearch] = useState("");
  const [requestsPage, setRequestsPage] = useState(1);
  const [requestsPagination, setRequestsPagination] = useState<PaymentPaginationMeta>({
    page: 1,
    pageSize: 50,
    total: 0,
    totalPages: 1,
    hasMore: false,
  });

  const [pendingPaymentsCount, setPendingPaymentsCount] = useState(0);
  const [clients, setClients] = useState<StaffClientAccount[]>([]);
  const [availableCustomers, setAvailableCustomers] = useState<AvailableCustomerOption[]>([]);
  const [unlinkedCustomers, setUnlinkedCustomers] = useState<UnlinkedCustomerOption[]>([]);
  const [unifiedClients, setUnifiedClients] = useState<UnifiedClientOption[]>([]);
  const [requests, setRequests] = useState<StaffRequestItem[]>([]);
  const [projects, setProjects] = useState<Array<{ id: string; code: string; nameAr: string }>>([]);
  const [treasuries, setTreasuries] = useState<Array<{ id: string; code: string; nameAr: string }>>([]);
  const [waDrafts, setWaDrafts] = useState<WhatsAppDraftRecord[]>([]);
  const [waStatusFilter, setWaStatusFilter] = useState("PENDING_APPROVAL");
  const [waSettings, setWaSettings] = useState<TenantWhatsAppSettingsPublic | null>(null);
  const [formCfg, setFormCfg] = useState<TenantFormConfig | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setClientsDebouncedSearch(clientsSearchInput.trim());
      setClientsPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [clientsSearchInput]);

  useEffect(() => {
    const t = setTimeout(() => {
      setRequestsDebouncedSearch(requestsSearchInput.trim());
      setRequestsPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [requestsSearchInput]);

  const loadAll = useCallback(async (manual = false) => {
    setLoading(true);
    try {
      const cQs = new URLSearchParams({
        page: String(clientsPage),
        pageSize: "50",
      });
      if (clientsDebouncedSearch) cQs.set("search", clientsDebouncedSearch);

      const rQs = new URLSearchParams({
        page: String(requestsPage),
        pageSize: "50",
      });
      if (showHiddenStaffRequests) rQs.set("includeHidden", "1");
      if (requestsDebouncedSearch) rQs.set("search", requestsDebouncedSearch);

      const [cRes, rRes, wRes, fRes, pRes] = await Promise.all([
        isSalesDesk
          ? Promise.resolve(null)
          : fetch(`/api/portal-admin/clients?${cQs.toString()}`, { cache: "no-store" }),
        fetch(`/api/portal-admin/requests?${rQs.toString()}`, { cache: "no-store" }),
        fetch(`/api/whatsapp-outbox?status=${encodeURIComponent(waStatusFilter)}`, { cache: "no-store" }),
        fetch("/api/portal-admin/form-config", { cache: "no-store" }),
        fetch("/api/portal-admin/payments?status=PENDING_VERIFICATION&pageSize=1", { cache: "no-store" }),
      ]);

      if (cRes && cRes.ok) {
        const cData = (await cRes.json()) as {
          clients?: StaffClientAccount[];
          pagination?: PaymentPaginationMeta;
          availableCustomers?: AvailableCustomerOption[];
          unlinkedCustomers?: UnlinkedCustomerOption[];
          unifiedClients?: UnifiedClientOption[];
        };
        setClients(cData.clients || []);
        if (cData.pagination) setClientsPagination(cData.pagination);
        setAvailableCustomers(cData.availableCustomers || []);
        setUnlinkedCustomers(cData.unlinkedCustomers || []);
        if (Array.isArray(cData.unifiedClients)) setUnifiedClients(cData.unifiedClients);
      }
      if (rRes.ok) {
        const rData = (await rRes.json()) as {
          requests?: StaffRequestItem[];
          pagination?: PaymentPaginationMeta;
          projects?: Array<{ id: string; code: string; nameAr: string }>;
          treasuries?: Array<{ id: string; code: string; nameAr: string }>;
          unifiedClients?: UnifiedClientOption[];
        };
        setRequests(rData.requests || []);
        if (rData.pagination) setRequestsPagination(rData.pagination);
        if (rData.projects) setProjects(rData.projects);
        if (rData.treasuries) setTreasuries(rData.treasuries);
        if (Array.isArray(rData.unifiedClients)) setUnifiedClients(rData.unifiedClients);
      }
      if (wRes.ok) {
        const wData = (await wRes.json()) as {
          drafts?: WhatsAppDraftRecord[];
          settings?: TenantWhatsAppSettingsPublic;
        };
        setWaDrafts(wData.drafts || []);
        if (wData.settings) setWaSettings(wData.settings);
      }
      if (fRes.ok) {
        const fData = (await fRes.json()) as { formConfig?: TenantFormConfig };
        if (fData.formConfig) setFormCfg(fData.formConfig);
      }
      if (pRes.ok) {
        const pData = (await pRes.json()) as { pagination?: { total?: number } };
        setPendingPaymentsCount(pData.pagination?.total ?? 0);
      }
      setLastRefreshedAt(new Date().toISOString());
      if (manual) onToast("✅ تم تحديث بوابة العملاء وإيصالات السداد وقائمة الإشعارات");
    } catch {
      onToast("تعذر تحميل بيانات بوابة العملاء");
    } finally {
      setLoading(false);
    }
  }, [isSalesDesk, waStatusFilter, showHiddenStaffRequests, clientsPage, clientsDebouncedSearch, requestsPage, requestsDebouncedSearch, onToast]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadAll(false);
    });
    return () => {
      active = false;
    };
  }, [loadAll]);

  const { visible: visibleRequests, hiddenCount: hiddenRequestsCount } =
    filterOutSyntheticTestRecords(requests, hideTestRecords);
  const { visible: visibleClients, hiddenCount: hiddenClientsCount } =
    filterOutSyntheticTestRecords(clients, hideTestRecords);
  const { visible: visibleWaDrafts, hiddenCount: hiddenWaCount } =
    filterOutSyntheticTestRecords(waDrafts, hideTestRecords);

  const pendingClientsCount = visibleClients.filter((c) => c.status === "PENDING_APPROVAL").length;
  const openRequestsCount = visibleRequests.filter((r) =>
    ["PENDING_REVIEW", "RETURNED_TO_CLIENT", "CONFIRMED", "READY_FOR_PICKUP"].includes(r.status)
  ).length;
  const pendingWaCount = visibleWaDrafts.filter((w) => w.status === "PENDING_APPROVAL").length;
  const totalHiddenTestCount = hiddenRequestsCount + hiddenClientsCount + hiddenWaCount;

  const navItems = isSalesDesk
    ? [
        { id: "requests" as const, label: `طلبات العملاء الواردة (${openRequestsCount})`, Icon: PackageCheck },
        { id: "threads" as const, label: "المحادثات والمرفقات", Icon: MessageSquare },
        { id: "payments" as const, label: `إيصالات السداد (${pendingPaymentsCount})`, Icon: CreditCard },
        { id: "whatsapp" as const, label: `الإشعارات (${pendingWaCount})`, Icon: MessageSquare },
      ]
    : [
        { id: "catalog" as const, label: "الكتالوج والأسعار", Icon: Globe },
        { id: "requests" as const, label: `طلبات العملاء (${openRequestsCount})`, Icon: PackageCheck },
        { id: "threads" as const, label: "المحادثات والمرفقات", Icon: MessageSquare },
        { id: "payments" as const, label: `إيصالات السداد (${pendingPaymentsCount})`, Icon: CreditCard },
        { id: "registrations" as const, label: `تسجيلات العملاء (${pendingClientsCount})`, Icon: UserCheck },
        { id: "accounts" as const, label: "حسابات العملاء", Icon: UserCheck },
        { id: "whatsapp" as const, label: `موافقات واتساب (${pendingWaCount})`, Icon: MessageSquare },
        ...(canManageSettings
          ? [
              { id: "payment_channels" as const, label: "قنوات الدفع", Icon: Wallet },
              { id: "settings" as const, label: "إعدادات البوابة", Icon: Settings },
            ]
          : []),
      ];

  return (
    <div className="space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-1.5">
          {navItems.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setSection(id);
                if (!isSalesDesk && typeof window !== "undefined") {
                  window.sessionStorage.setItem("uas_portal_admin_section", id);
                }
              }}
              className={`px-3 py-1.5 rounded-xl font-bold inline-flex items-center gap-1.5 transition ${
                activeSection === id
                  ? "accent-bg shadow-sm"
                  : "border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {isSalesDesk && onOpenFullPortalAdmin && (
            <button
              type="button"
              onClick={() => onOpenFullPortalAdmin()}
              className="px-2.5 py-1.5 rounded-xl border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 font-bold inline-flex items-center gap-1 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>إدارة البوابة الكاملة</span>
            </button>
          )}
          <LiveStoreLauncher />
          <button
            type="button"
            onClick={() => setHideTestRecords((prev) => !prev)}
            className={`px-2.5 py-1.5 rounded-xl border font-bold inline-flex items-center gap-1 ${
              hideTestRecords
                ? "border-slate-300 dark:border-slate-700"
                : "border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-300"
            }`}
            title="إظهار أو إخفاء سجلات الاختبار المؤقتة"
          >
            {hideTestRecords ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            <span>
              {hideTestRecords ? `إخفاء الاختبار (${totalHiddenTestCount})` : "عرض سجلات الاختبار"}
            </span>
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadAll(true)}
            className="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>{loading ? "تحديث..." : "تحديث"}</span>
          </button>
          {lastRefreshedAt && (
            <span className="text-[10px] text-slate-500">
              {formatRefreshTimestamp(lastRefreshedAt)}
            </span>
          )}
        </div>
      </div>

      {!isSalesDesk && activeSection === "catalog" && (
        <PortalCatalogPublishSection
          formConfig={formCfg}
          hideTestRecords={hideTestRecords}
          onToast={onToast}
        />
      )}

      {(activeSection === "threads" || activeSection === "requests") && (
        <PortalOrdersThreadsSection
          activeSection={activeSection}
          threadTargetOrderId={threadTargetOrderId}
          setThreadTargetOrderId={setThreadTargetOrderId}
          setSection={(s) => setSection(s)}
          visibleRequests={visibleRequests}
          unifiedClients={unifiedClients}
          projects={projects}
          treasuries={treasuries}
          formCfg={formCfg}
          hideTestRecords={hideTestRecords}
          setHideTestRecords={setHideTestRecords}
          hiddenRequestsCount={hiddenRequestsCount}
          requestsSearchInput={requestsSearchInput}
          setRequestsSearchInput={setRequestsSearchInput}
          setRequestsPage={setRequestsPage}
          requestsPagination={requestsPagination}
          loadAll={loadAll}
          onRefreshState={onRefreshState}
          onToast={onToast}
        />
      )}

      {!isSalesDesk && (activeSection === "accounts" || activeSection === "registrations") && (
        <PortalClientsRegistrationsSection
          activeSection={activeSection}
          isSalesDesk={isSalesDesk}
          staffSignature={staffSignature}
          setSection={(s) => setSection(s)}
          visibleClients={visibleClients}
          availableCustomers={availableCustomers}
          unlinkedCustomers={unlinkedCustomers}
          unifiedClients={unifiedClients}
          clientsSearchInput={clientsSearchInput}
          setClientsSearchInput={setClientsSearchInput}
          setClientsPage={setClientsPage}
          clientsPagination={clientsPagination}
          loadAll={loadAll}
          onRefreshState={onRefreshState}
          onToast={onToast}
        />
      )}

      {(activeSection === "payments" ||
        activeSection === "payment_channels" ||
        activeSection === "whatsapp" ||
        activeSection === "settings") && (
        <PortalPaymentsChannelsSection
          activeSection={activeSection}
          isSalesDesk={isSalesDesk}
          canManageSettings={canManageSettings}
          visibleWaDrafts={visibleWaDrafts}
          clients={visibleClients}
          waStatusFilter={waStatusFilter}
          setWaStatusFilter={setWaStatusFilter}
          waSettings={waSettings}
          setWaSettings={setWaSettings}
          formCfg={formCfg}
          setFormCfg={setFormCfg}
          loadAll={loadAll}
          onToast={onToast}
        />
      )}
    </div>
  );
}
