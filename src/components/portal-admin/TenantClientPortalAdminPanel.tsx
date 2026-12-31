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
  onOpenPortalHub,
  onOpenCatalogPricing,
  staffSignature,
  onRefreshState,
  onToast,
}: TenantClientPortalAdminPanelProps) {
  const isSalesDesk = mode === "sales_desk";
  const isSettingsOnly = mode === "settings_only";
  const [section, setSection] = useState<PortalAdminSectionId>(() => {
    if (isSettingsOnly) {
      return initialSection === "payment_channels" ? "payment_channels" : "settings";
    }
    if (typeof window !== "undefined") {
      const pending = window.sessionStorage.getItem("uas_portal_admin_section");
      if (pending) {
        if (isSalesDesk) {
          window.sessionStorage.removeItem("uas_portal_admin_section");
        }
        const validSalesDesk =
          pending === "requests" ||
          pending === "threads" ||
          pending === "payments" ||
          pending === "registrations" ||
          pending === "accounts" ||
          pending === "whatsapp" ||
          ((pending === "payment_channels" || pending === "settings") && canManageSettings);
        const validFullAdmin =
          pending === "catalog" || validSalesDesk;
        if ((isSalesDesk && validSalesDesk) || (!isSalesDesk && validFullAdmin)) {
          return pending as PortalAdminSectionId;
        }
      }
    }
    if (isSalesDesk) {
      return initialSection === "payments" ||
        initialSection === "whatsapp" ||
        initialSection === "threads" ||
        initialSection === "registrations" ||
        initialSection === "accounts" ||
        ((initialSection === "payment_channels" || initialSection === "settings") && canManageSettings)
        ? initialSection
        : "requests";
    }
    return initialSection;
  });

  const activeSection: PortalAdminSectionId = isSettingsOnly
    ? section === "payment_channels"
      ? "payment_channels"
      : "settings"
    : !canManageSettings && (section === "settings" || section === "payment_channels")
      ? "requests"
      : isSalesDesk && section === "catalog"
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
        isSettingsOnly
          ? Promise.resolve(null)
          : fetch(`/api/portal-admin/clients?${cQs.toString()}`, { cache: "no-store" }),
        isSettingsOnly
          ? Promise.resolve(null)
          : fetch(`/api/portal-admin/requests?${rQs.toString()}`, { cache: "no-store" }),
        fetch(`/api/whatsapp-outbox?status=${encodeURIComponent(waStatusFilter)}`, { cache: "no-store" }),
        fetch("/api/portal-admin/form-config", { cache: "no-store" }),
        isSettingsOnly
          ? Promise.resolve(null)
          : fetch("/api/portal-admin/payments?status=PENDING_VERIFICATION&pageSize=1", { cache: "no-store" }),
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
      if (rRes && rRes.ok) {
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
      if (pRes && pRes.ok) {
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
  }, [isSettingsOnly, waStatusFilter, showHiddenStaffRequests, clientsPage, clientsDebouncedSearch, requestsPage, requestsDebouncedSearch, onToast]);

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

  useEffect(() => {
    if (!isSalesDesk || typeof window === "undefined") return;
    const handlePortalSectionEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<string>).detail;
      if (
        detail === "requests" ||
        detail === "threads" ||
        detail === "payments" ||
        detail === "registrations" ||
        detail === "accounts" ||
        detail === "whatsapp" ||
        ((detail === "payment_channels" || detail === "settings") && canManageSettings)
      ) {
        setSection(detail);
      }
    };
    window.addEventListener("uas:portal-admin-section", handlePortalSectionEvent);
    return () => window.removeEventListener("uas:portal-admin-section", handlePortalSectionEvent);
  }, [isSalesDesk, canManageSettings]);

  const navItems = isSettingsOnly
    ? canManageSettings
      ? [
          { id: "settings" as const, label: "إعدادات البوابة والنماذج وواتساب", Icon: Settings },
          { id: "payment_channels" as const, label: "قنوات الدفع والاستقبال", Icon: Wallet },
        ]
      : []
    : isSalesDesk
      ? [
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
    <div className="space-y-3 text-xs">
      {isSettingsOnly && (
        <div
          data-testid="portal-settings-canonical-links"
          className="rounded-2xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/50 dark:bg-emerald-950/25 px-4 py-3 flex flex-wrap items-center justify-between gap-2"
        >
          <p className="text-[11px] font-bold text-emerald-900 dark:text-emerald-200">
            هذه الشاشة مخصصة لإعدادات البوابة والنماذج وقنوات الدفع فقط. لإدارة الطلبات الواردة والمحادثات والتسجيلات وإيصالات السداد أو الكتالوج والتسعير استخدم مصدرها الموحد:
          </p>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {onOpenPortalHub && (
              <button
                type="button"
                data-testid="system-portal-goto-orders-hub"
                onClick={onOpenPortalHub}
                className="px-3 py-1.5 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1.5"
              >
                <PackageCheck className="w-3.5 h-3.5" />
                <span>بوابة الطلبات والمحادثات</span>
              </button>
            )}
            {onOpenCatalogPricing && (
              <button
                type="button"
                data-testid="system-portal-goto-catalog"
                onClick={onOpenCatalogPricing}
                className="px-3 py-1.5 rounded-xl border border-emerald-400/60 bg-white dark:bg-slate-900 text-emerald-800 dark:text-emerald-200 font-bold inline-flex items-center gap-1.5 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
              >
                <Globe className="w-3.5 h-3.5" />
                <span>الكتالوج والتسعير</span>
              </button>
            )}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-1.5 ps-2 pe-2">
          {navItems.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setSection(id);
                if (!isSalesDesk && !isSettingsOnly && typeof window !== "undefined") {
                  window.sessionStorage.setItem("uas_portal_admin_section", id);
                }
              }}
              className={`px-3 py-1.5 rounded-xl font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition ${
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

        <div className="flex flex-wrap items-center gap-1.5 shrink-0 ps-2 pe-2">
          {isSalesDesk && onOpenCatalogPricing && (
            <button
              type="button"
              data-testid="portal-hub-goto-catalog"
              onClick={onOpenCatalogPricing}
              className="px-2.5 py-1.5 rounded-xl border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 font-bold inline-flex items-center gap-1 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
            >
              <Globe className="w-3.5 h-3.5" />
              <span>الكتالوج والتسعير</span>
            </button>
          )}
          {!isSalesDesk && onOpenFullPortalAdmin && (
            <button
              type="button"
              onClick={() => onOpenFullPortalAdmin("settings")}
              className="px-2.5 py-1.5 rounded-xl border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 font-bold inline-flex items-center gap-1 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>إعدادات البوابة</span>
            </button>
          )}
          {!isSettingsOnly && (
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
          )}
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadAll(true)}
            className="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
            title={lastRefreshedAt ? `آخر تحديث: ${lastRefreshedAt.slice(11, 19)}` : "تحديث"}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>{loading ? "تحديث..." : "تحديث"}</span>
          </button>
        </div>
      </div>

      {!isSalesDesk && !isSettingsOnly && activeSection === "catalog" && (
        <PortalCatalogPublishSection
          formConfig={formCfg}
          hideTestRecords={hideTestRecords}
          onToast={onToast}
        />
      )}

      {!isSettingsOnly && (activeSection === "threads" || activeSection === "requests") && (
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

      {!isSettingsOnly && (activeSection === "accounts" || activeSection === "registrations") && (
        <PortalClientsRegistrationsSection
          activeSection={activeSection}
          isSalesDesk={false}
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
          isSalesDesk={false}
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
