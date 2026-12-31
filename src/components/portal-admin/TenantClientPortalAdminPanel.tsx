"use client";

import { useId, useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Copy,
  CornerUpLeft,
  CreditCard,
  Eye,
  EyeOff,
  FolderOpen,
  Globe,
  KeyRound,
  Layers,
  Link2,
  MessageSquare,
  PackageCheck,
  Plus,
  RefreshCw,
  Save,
  Search,
  Send,
  Settings,
  Trash2,
  UserCheck,
  Wallet,
  XCircle,
} from "lucide-react";
import { ClientAccountsControlPanel } from "@/components/portal-admin/ClientAccountsControlPanel";
import {
  DEFAULT_RETURN_EDIT_PERMISSIONS,
  RETURN_EDIT_PERMISSION_LABELS_AR,
  type ReturnEditPermissions,
} from "@/lib/clientPortal/portalPolicy";
import { PortalAdminPaymentGateSection } from "@/components/portal-admin/PortalAdminPaymentGateSection";
import type { PaymentPaginationMeta } from "@/components/client-portal/ClientPaymentsSection";
import { openExternalOrWhatsApp } from "@/lib/nativeBridge";
import { computeSaleTotals, fmtNum } from "@/lib/formulas";
import {
  formatIsoToDmyTime,
  formatMoney,
  formatRefreshTimestamp,
} from "@/lib/uiFormatters";
import { ActionOverflowMenu } from "@/components/ActionOverflowMenu";
import {
  BulkRowCheckbox,
  BulkSelectMasterBar,
  StickyBulkActionBar,
  useBulkSelection,
} from "@/components/BulkSelectionActionBar";
import { PhoneContactInput } from "@/components/PhoneContactInput";
import { SvgAvatar } from "@/components/SvgAvatar";
import { PortalCatalogBoardAdminSection } from "@/components/portal-admin/PortalCatalogBoardAdminSection";
import { StaffPortalThreadsSection } from "@/components/portal-admin/StaffPortalThreadsSection";
import { LiveStoreLauncher } from "@/components/marketplace/LiveStoreLauncher";
import { groupRequestsByClientAndMonth } from "@/lib/clientPortal/requestGrouping";
import { filterOutSyntheticTestRecords, isSyntheticTestRecord } from "@/lib/testRecordHygiene";
import type { AmendmentDiffEntry } from "@/lib/clientPortal/portalTypes";
import type { TenantFormConfig } from "@/lib/clientPortal/portalConfig";
import type { TenantWhatsAppSettingsPublic } from "@/lib/whatsapp/outboxService";
import { getSectorUnitOptions } from "@/lib/sectorTerminology";

interface StaffClientAccount {
  id: string;
  customerId: string | null;
  fullName: string;
  tradeName: string | null;
  phone: string;
  email: string;
  avatarUrl?: string;
  avatarColor?: string;
  avatarChar?: string;
  mustChangePassword?: boolean;
  clientType: string;
  preferredPickup: string;
  status: string;
  creditLimit: number;
  linkedCustomerCode?: string | null;
  linkedAccountCode?: string | null;
  createdAt: string;
}

interface UnifiedClientOption {
  clientKey: string;
  customerId: string | null;
  customerCode: string | null;
  accountCode: string | null;
  portalAccountId: string | null;
  portalStatus: string | null;
  fullName: string;
  tradeName: string | null;
  phone: string;
  email: string | null;
  creditLimit: number;
  orderCount: number;
  openOrderCount: number;
  origin: "UNIFIED" | "ERP_ONLY" | "PORTAL_ONLY";
  needsSync: boolean;
}

function portalStatusBadgeLabel(status: string | null): string {
  if (status === "ACTIVE") return "مفعل في البوابة";
  if (status === "PENDING_APPROVAL") return "بانتظار الاعتماد";
  if (status === "SUSPENDED") return "موقوف في البوابة";
  if (status === "REJECTED") return "مرفوض";
  return "غير مربوط بالبوابة";
}

interface StaffRequestLineItem {
  id: string;
  itemId: string | null;
  itemTitle: string;
  requestedQty: number;
  confirmedQty: number | null;
  unitCode?: string;
  unitLabel?: string;
  customUnitLabel?: string | null;
  displayUnitLabel: string;
  unitPrice: number;
  lineTotal: number;
  isNew?: boolean;
  remove?: boolean;
}

interface StaffRequestItem {
  id: string;
  requestNumber: string;
  status: string;
  statusLabelAr: string;
  pickupType?: string;
  pickupLocation: string;
  pickupNotes: string | null;
  reserveStock: boolean;
  totalEstimated: number;
  totalConfirmed: number;
  linkedInvoiceId: string | null;
  linkedSaleId?: string | null;
  linkedSalesRecordId?: string | null;
  linkedDraftId?: string | null;
  projectId?: string | null;
  creditPaidPlanned?: number;
  debitPlanned?: number;
  approvedByName?: string | null;
  approvedAt?: string | null;
  reviewerRemarks?: string | null;
  amendmentDiff?: AmendmentDiffEntry[];
  revisionNumber?: number;
  returnedToClientAt?: string | null;
  returnedToClientAtDisplay?: string | null;
  returnedByName?: string | null;
  clientResponseStatus?: string | null;
  clientResponseStatusLabelAr?: string | null;
  clientResponseNote?: string | null;
  clientRespondedAt?: string | null;
  clientRespondedAtDisplay?: string | null;
  sectorType?: string;
  submissionType?: string;
  isArchived?: boolean;
  archivedAt?: string | null;
  archivedAtDisplay?: string | null;
  isHiddenByStaff?: boolean;
  createdAt: string;
  createdAtDisplay?: string;
  updatedAt?: string;
  updatedAtDisplay?: string;
  approvedAtDisplay?: string | null;
  reviewedAt?: string | null;
  reviewedAtDisplay?: string | null;
  readyAt?: string | null;
  readyAtDisplay?: string | null;
  handedOverAt?: string | null;
  handedOverAtDisplay?: string | null;
  canArchiveOrHide?: boolean;
  canSafelyDelete?: boolean;
  clientAccount?: {
    id: string;
    fullName: string;
    phone: string;
    customerId: string | null;
    avatarUrl?: string;
    avatarColor?: string;
    avatarChar?: string;
  };
  lines: StaffRequestLineItem[];
}

interface WhatsAppDraftRecord {
  id: string;
  draftNumber: string;
  direction?: string;
  eventType: string;
  recipientName: string;
  recipientPhone: string;
  originalMessageText: string;
  finalMessageText: string;
  status: string;
  dispatchChannel: string;
  externalMessageId?: string | null;
  retryCount?: number;
  lastError?: string | null;
  approvedByName: string | null;
  approvedAt?: string | null;
  approvedAtDisplay?: string | null;
  sentAt: string | null;
  sentAtDisplay?: string | null;
  deliveredAtDisplay?: string | null;
  readAtDisplay?: string | null;
  skippedReason: string | null;
  createdAt: string;
  createdAtDisplay?: string;
}

export type PortalAdminSectionId =
  | "registrations"
  | "requests"
  | "threads"
  | "catalog"
  | "payments"
  | "payment_channels"
  | "whatsapp"
  | "accounts"
  | "settings";

export type PortalAdminPanelMode = "full_admin" | "sales_desk";

interface TenantClientPortalAdminPanelProps {
  initialSection?: PortalAdminSectionId;
  mode?: PortalAdminPanelMode;
  canManageSettings?: boolean;
  onOpenFullPortalAdmin?: (targetSection?: PortalAdminSectionId) => void;
  staffSignature?: string;
  onRefreshState?: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function TenantClientPortalAdminPanel({
  initialSection = "requests",
  mode = "full_admin",
  canManageSettings = true,
  onOpenFullPortalAdmin,
  staffSignature,
  onRefreshState,
  onToast,
}: TenantClientPortalAdminPanelProps) {
  const formUid = useId();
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
        window.sessionStorage.removeItem("uas_portal_admin_section");
        return pending;
      }
    }
    return initialSection;
  });
  const activeSection: PortalAdminSectionId =
    isSalesDesk && section !== "requests" && section !== "threads" && section !== "payments" && section !== "whatsapp"
      ? "requests"
      : section;
  const [threadTargetOrderId, setThreadTargetOrderId] = useState<string | null>(null);
  const [reqReturnPerms, setReqReturnPerms] = useState<Record<string, Partial<ReturnEditPermissions>>>({});
  const [loading, setLoading] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState("");
  const [hideTestRecords, setHideTestRecords] = useState(true);
  const [showHiddenStaffRequests, setShowHiddenStaffRequests] = useState(false);
  const [bulkReqBusy, setBulkReqBusy] = useState(false);
  const [reqViewMode, setReqViewMode] = useState<"directories" | "flat">("directories");
  const [selectedClientDir, setSelectedClientDir] = useState<string>("ALL");
  const [selectedMonthDir, setSelectedMonthDir] = useState<string>("ALL");
  const [sectorFilter, setSectorFilter] = useState<"ALL" | "COMMERCIAL">("COMMERCIAL");
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({});

  // Server-side search & pagination for 1,000+ scale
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

  // Registrations & Client Password Reset
  const [clients, setClients] = useState<StaffClientAccount[]>([]);
  const [availableCustomers, setAvailableCustomers] = useState<
    Array<{
      id: string;
      code: string;
      nameAr: string;
      phone: string;
      creditLimit?: number;
      accountCode?: string | null;
      hasPortalAccount?: boolean;
    }>
  >([]);
  const [unlinkedCustomers, setUnlinkedCustomers] = useState<
    Array<{
      id: string;
      code: string;
      nameAr: string;
      phone: string;
      creditLimit: number;
      accountCode: string | null;
    }>
  >([]);
  const [provisionEmailByCust, setProvisionEmailByCust] = useState<Record<string, string>>({});
  const [provisionBusyCustId, setProvisionBusyCustId] = useState<string | null>(null);
  const [editingUnlinkedCustId, setEditingUnlinkedCustId] = useState<string | null>(null);
  const [unlinkedCustDraft, setUnlinkedCustDraft] = useState<{
    nameAr: string;
    phone: string;
    creditLimit: string;
  }>({ nameAr: "", phone: "", creditLimit: "0" });
  const [unlinkedLifecycleBusyId, setUnlinkedLifecycleBusyId] = useState<string | null>(null);
  const [editingLinkedClientId, setEditingLinkedClientId] = useState<string | null>(null);
  const [linkedClientDraft, setLinkedClientDraft] = useState<{
    fullName: string;
    tradeName: string;
    phone: string;
  }>({ fullName: "", tradeName: "", phone: "" });
  const [linkedClientSaveBusyId, setLinkedClientSaveBusyId] = useState<string | null>(null);

  const startEditLinkedClient = (c: {
    id: string;
    fullName: string;
    tradeName?: string | null;
    phone: string;
  }) => {
    setEditingLinkedClientId(c.id);
    setLinkedClientDraft({
      fullName: c.fullName || "",
      tradeName: c.tradeName || "",
      phone: c.phone || "",
    });
  };

  const handleSaveLinkedClientProfile = async (clientId: string) => {
    const cleanName = linkedClientDraft.fullName.trim();
    const cleanPhone = linkedClientDraft.phone.trim();
    if (!cleanName || !cleanPhone) {
      onToast?.("⚠️ يرجى إدخال اسم العميل ورقم الجوال");
      return;
    }
    setLinkedClientSaveBusyId(clientId);
    try {
      const res = await fetch("/api/portal-admin/clients", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(staffSignature ? { "x-uas-signature": staffSignature } : {}),
        },
        body: JSON.stringify({
          action: "UPDATE_CLIENT_PROFILE",
          clientId,
          fullName: cleanName,
          tradeName: linkedClientDraft.tradeName.trim(),
          phone: cleanPhone,
        }),
      });
      const data = (await res.json()) as { success?: boolean; message?: string; error?: string };
      if (!res.ok || !data.success) {
        onToast?.(`⚠️ ${data.error || "تعذر تحديث بيانات العميل"}`);
        return;
      }
      onToast?.(data.message || "✅ تم تحديث اسم العميل ورقم الجوال");
      setEditingLinkedClientId(null);
      await loadAll(false);
    } catch {
      onToast?.("⚠️ خطأ في الاتصال أثناء تحديث بيانات العميل");
    } finally {
      setLinkedClientSaveBusyId(null);
    }
  };

  const startEditUnlinkedCustomer = (uc: {
    id: string;
    nameAr: string;
    phone: string;
    creditLimit: number;
  }) => {
    setEditingUnlinkedCustId(uc.id);
    setUnlinkedCustDraft({
      nameAr: uc.nameAr || "",
      phone: uc.phone || "",
      creditLimit: String(uc.creditLimit ?? 0),
    });
  };

  const handleSaveUnlinkedCustomer = async (uc: {
    id: string;
    code: string;
  }) => {
    const cleanName = unlinkedCustDraft.nameAr.trim();
    if (!cleanName) {
      onToast?.("⚠️ يرجى إدخال اسم العميل");
      return;
    }
    setUnlinkedLifecycleBusyId(uc.id);
    try {
      const res = await fetch("/api/sales/customers", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          ...(staffSignature ? { "x-uas-signature": staffSignature } : {}),
        },
        body: JSON.stringify({
          id: uc.id,
          nameAr: cleanName,
          phone: unlinkedCustDraft.phone.trim(),
          creditLimit: Math.max(0, Number(unlinkedCustDraft.creditLimit || 0)),
        }),
      });
      const data = (await res.json()) as { success?: boolean; error?: string };
      if (!res.ok || !data.success) {
        onToast?.(`⚠️ ${data.error || "تعذر تعديل بيانات العميل"}`);
        return;
      }
      onToast?.(`✅ تم تحديث بيانات العميل (${uc.code}) في دليل الحسابات`);
      setEditingUnlinkedCustId(null);
      await loadAll(false);
    } catch {
      onToast?.("⚠️ خطأ في الاتصال أثناء تعديل بيانات العميل");
    } finally {
      setUnlinkedLifecycleBusyId(null);
    }
  };

  const handleDeleteOrArchiveUnlinkedCustomer = async (
    uc: { id: string; code: string; nameAr: string },
    mode: "SAFE_DELETE" | "ARCHIVE"
  ) => {
    const confirmed =
      typeof window === "undefined"
        ? true
        : window.confirm(
            mode === "ARCHIVE"
              ? `هل تريد أرشفة العميل "${uc.nameAr}" (${uc.code}) وإيقاف الترحيل على حساب الأستاذ المرتبط؟`
              : `هل تريد حذف العميل "${uc.nameAr}" (${uc.code})؟ (سيتم الحذف النهائي إذا لم تكن هناك فواتير أو قيود، أو الأرشفة تلقائياً لحماية السجلات المحاسبية)`
          );
    if (!confirmed) return;

    setUnlinkedLifecycleBusyId(uc.id);
    try {
      const res = await fetch(
        `/api/sales/customers?id=${encodeURIComponent(uc.id)}&action=${mode}`,
        {
          method: "DELETE",
          headers: {
            "Content-Type": "application/json",
            ...(staffSignature ? { "x-uas-signature": staffSignature } : {}),
          },
          body: JSON.stringify({ id: uc.id, action: mode }),
        }
      );
      const data = (await res.json()) as {
        success?: boolean;
        actionTaken?: string;
        message?: string;
        error?: string;
      };
      if (!res.ok || !data.success) {
        onToast?.(`⚠️ ${data.error || "تعذر تنفيذ العملية على العميل"}`);
        return;
      }
      onToast?.(
        `✅ ${
          data.message ||
          (mode === "ARCHIVE"
            ? `تمت أرشفة العميل (${uc.code})`
            : `تم حذف / أرشفة العميل (${uc.code}) بنجاح`)
        }`
      );
      if (editingUnlinkedCustId === uc.id) setEditingUnlinkedCustId(null);
      await loadAll(false);
    } catch {
      onToast?.("⚠️ خطأ في الاتصال أثناء حذف/أرشفة العميل");
    } finally {
      setUnlinkedLifecycleBusyId(null);
    }
  };
  const [syncBusyKey, setSyncBusyKey] = useState<string | null>(null);
  const [unifiedClients, setUnifiedClients] = useState<UnifiedClientOption[]>([]);
  const [creditEdits, setCreditEdits] = useState<Record<string, string>>({});
  const [linkCustEdits, setLinkCustEdits] = useState<Record<string, string>>({});
  const [resetBusyClientId, setResetBusyClientId] = useState<string | null>(null);
  const [resetResultBanner, setResetResultBanner] = useState<{
    clientName: string;
    phone: string;
    temporaryPassword: string;
    resetCode: string;
  } | null>(null);
  const [copiedResetFlag, setCopiedResetFlag] = useState(false);

  // Incoming Requests & Staff Amendments
  const [requests, setRequests] = useState<StaffRequestItem[]>([]);
  const [projects, setProjects] = useState<Array<{ id: string; code: string; nameAr: string }>>([]);
  const [treasuries, setTreasuries] = useState<Array<{ id: string; code: string; nameAr: string }>>([]);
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

  // WhatsApp Outbox
  const [waDrafts, setWaDrafts] = useState<WhatsAppDraftRecord[]>([]);
  const [waStatusFilter, setWaStatusFilter] = useState("PENDING_APPROVAL");
  const [waEdits, setWaEdits] = useState<Record<string, string>>({});
  const [waSettings, setWaSettings] = useState<TenantWhatsAppSettingsPublic | null>(null);
  const [waApiTokenInput, setWaApiTokenInput] = useState("");
  const [waWebhookSecretInput, setWaWebhookSecretInput] = useState("");
  const [waVerifyTokenInput, setWaVerifyTokenInput] = useState("");

  // Form Config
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
          availableCustomers?: Array<{
            id: string;
            code: string;
            nameAr: string;
            phone: string;
            creditLimit?: number;
            accountCode?: string | null;
            hasPortalAccount?: boolean;
          }>;
          unlinkedCustomers?: Array<{
            id: string;
            code: string;
            nameAr: string;
            phone: string;
            creditLimit: number;
            accountCode: string | null;
          }>;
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
  }, [isSalesDesk, waStatusFilter, showHiddenStaffRequests, clientsPage, clientsDebouncedSearch, requestsPage, requestsDebouncedSearch, onToast, setWaSettings, setFormCfg]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadAll(false);
    });
    return () => {
      active = false;
    };
  }, [loadAll]);

  async function handleReviewClient(clientId: string, action: "APPROVE" | "REJECT" | "SUSPEND") {
    const res = await fetch("/api/portal-admin/clients", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientAccountId: clientId,
        action,
        creditLimit: creditEdits[clientId] !== undefined ? Number(creditEdits[clientId]) : undefined,
        linkCustomerId: linkCustEdits[clientId] || undefined,
      }),
    });
    const data = (await res.json()) as { message?: string; error?: string };
    if (!res.ok) {
      onToast(data.error || "تعذر تنفيذ العملية");
      return;
    }
    onToast(data.message || "✅ تم تحديث حالة العميل");
    await Promise.all([loadAll(false), onRefreshState?.()]);
  }

  async function handleProvisionFromCustomer(cust: {
    id: string;
    code: string;
    nameAr: string;
    phone: string;
    accountCode: string | null;
  }) {
    setProvisionBusyCustId(cust.id);
    try {
      const emailOverride = (provisionEmailByCust[cust.id] || "").trim();
      const res = await fetch("/api/portal-admin/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "SYNC_CUSTOMER_LINK",
          customerId: cust.id,
          email: emailOverride || undefined,
        }),
      });
      const data = (await res.json()) as {
        temporaryPassword?: string | null;
        message?: string;
        error?: string;
        client?: { fullName?: string; phone?: string };
      };
      if (!res.ok) {
        onToast(data.error || "تعذر تفعيل حساب بوابة العملاء");
        return;
      }
      if (data.temporaryPassword) {
        setResetResultBanner({
          clientName: data.client?.fullName || cust.nameAr,
          phone: data.client?.phone || cust.phone,
          temporaryPassword: data.temporaryPassword,
          resetCode: "",
        });
        setCopiedResetFlag(false);
      }
      onToast(data.message || "✅ تم تفعيل وربط حساب بوابة العملاء بنجاح");
      await Promise.all([loadAll(false), onRefreshState?.()]);
    } finally {
      setProvisionBusyCustId(null);
    }
  }

  async function handleSyncUnifiedClient(target: {
    key: string;
    customerId?: string | null;
    clientAccountId?: string | null;
    name: string;
    phone?: string;
  }) {
    setSyncBusyKey(target.key);
    try {
      const res = await fetch("/api/portal-admin/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "SYNC_CUSTOMER_LINK",
          ...(target.customerId ? { customerId: target.customerId } : {}),
          ...(target.clientAccountId ? { clientAccountId: target.clientAccountId } : {}),
        }),
      });
      const data = (await res.json()) as {
        temporaryPassword?: string | null;
        message?: string;
        error?: string;
        client?: { fullName?: string; phone?: string };
      };
      if (!res.ok) {
        onToast(data.error || "تعذر ربط ومزامنة حساب العميل");
        return;
      }
      if (data.temporaryPassword) {
        setResetResultBanner({
          clientName: data.client?.fullName || target.name,
          phone: data.client?.phone || target.phone || "",
          temporaryPassword: data.temporaryPassword,
          resetCode: "",
        });
        setCopiedResetFlag(false);
      }
      onToast(data.message || "✅ تم ربط ومزامنة حساب العميل بنجاح");
      await Promise.all([loadAll(false), onRefreshState?.()]);
    } finally {
      setSyncBusyKey(null);
    }
  }

  async function handleStaffResetClientPassword(client: StaffClientAccount) {
    if (
      !confirm(
        `هل تريد إعادة تعيين كلمة مرور العميل (${client.fullName})؟ سيتم إنهاء جلساته الحالية وإلزامه بتغيير كلمة المرور عند الدخول وتجهيز إشعار للمراجعة.`
      )
    ) {
      return;
    }
    setResetBusyClientId(client.id);
    try {
      const res = await fetch("/api/portal-admin/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientAccountId: client.id,
          action: "RESET_PASSWORD",
        }),
      });
      const data = (await res.json()) as {
        temporaryPassword?: string;
        resetCode?: string;
        message?: string;
        error?: string;
      };
      if (!res.ok || !data.temporaryPassword) {
        onToast(data.error || "تعذر إعادة تعيين كلمة مرور العميل");
        return;
      }
      setResetResultBanner({
        clientName: client.fullName,
        phone: client.phone,
        temporaryPassword: data.temporaryPassword,
        resetCode: data.resetCode || "",
      });
      setCopiedResetFlag(false);
      onToast(data.message || "✅ تم إنشاء كلمة مرور مؤقتة وإدراج إشعار للمراجعة");
      await loadAll(false);
    } finally {
      setResetBusyClientId(null);
    }
  }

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

  async function handleApproveAndSendWhatsApp(draft: WhatsAppDraftRecord) {
    const edited = waEdits[draft.id] !== undefined ? waEdits[draft.id] : draft.finalMessageText;
    const res = await fetch("/api/whatsapp-outbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "APPROVE_SEND",
        id: draft.id,
        editedMessageText: edited,
      }),
    });
    const data = (await res.json()) as {
      whatsappUrl?: string;
      message?: string;
      error?: string;
      messageRecord?: WhatsAppDraftRecord;
    };
    if (!res.ok) {
      onToast(data.error || "تعذر إرسال الرسالة");
      return;
    }
    if (data.whatsappUrl && (!waSettings || waSettings.provider === "WHATSAPP_WEB_LINK")) {
      openExternalOrWhatsApp(data.whatsappUrl);
    }
    onToast("✅ تم اعتماد وتجهيز الإشعار بنجاح");
    await loadAll(false);
  }

  async function handleSkipWhatsApp(draft: WhatsAppDraftRecord) {
    const res = await fetch("/api/whatsapp-outbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "SKIP",
        id: draft.id,
        reason: "تجاهل الإرسال بواسطة الموظف",
      }),
    });
    if (!res.ok) {
      onToast("تعذر تجاهل الرسالة");
      return;
    }
    onToast("تم تجاهل الرسالة وتسجيل ذلك");
    await loadAll(false);
  }

  async function handleRetryWhatsApp(draft: WhatsAppDraftRecord) {
    const edited = waEdits[draft.id] !== undefined ? waEdits[draft.id] : draft.finalMessageText;
    const res = await fetch("/api/whatsapp-outbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "RETRY",
        id: draft.id,
        editedMessageText: edited,
      }),
    });
    const data = (await res.json()) as { message?: string; error?: string };
    onToast(res.ok ? data.message || "✅ تمت إعادة المحاولة" : data.error || "تعذر إعادة الإرسال");
    await loadAll(false);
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

  const { visible: visibleRequests, hiddenCount: hiddenRequestsCount } =
    filterOutSyntheticTestRecords(requests, hideTestRecords);
  const { visible: visibleClients, hiddenCount: hiddenClientsCount } =
    filterOutSyntheticTestRecords(clients, hideTestRecords);
  const { visible: visibleWaDrafts, hiddenCount: hiddenWaCount } =
    filterOutSyntheticTestRecords(waDrafts, hideTestRecords);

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

  const pendingClientsCount = visibleClients.filter((c) => c.status === "PENDING_APPROVAL").length;
  const openRequestsCount = visibleRequests.filter((r) =>
    ["PENDING_REVIEW", "RETURNED_TO_CLIENT", "CONFIRMED", "READY_FOR_PICKUP"].includes(r.status)
  ).length;
  const pendingWaCount = visibleWaDrafts.filter((w) => w.status === "PENDING_APPROVAL").length;
  const totalHiddenTestCount = hiddenRequestsCount + hiddenClientsCount + hiddenWaCount;

  return (
    <div className="space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-1.5">
          {(isSalesDesk
            ? [
              { id: "requests" as const, label: `طلبات العملاء الواردة (${openRequestsCount})`, Icon: PackageCheck },
              { id: "threads" as const, label: "المحادثات والمرفقات", Icon: MessageSquare },
              { id: "payments" as const, label: `إيصالات السداد (${pendingPaymentsCount})`, Icon: CreditCard },
              { id: "whatsapp" as const, label: `الإشعارات (${pendingWaCount})`, Icon: MessageSquare },
            ]
            : [
              { id: "catalog" as const, label: "لوحة الأصناف والأسعار", Icon: Layers },
              { id: "requests" as const, label: `طلبات العملاء الواردة (${openRequestsCount})`, Icon: PackageCheck },
              { id: "threads" as const, label: "المحادثات والمرفقات", Icon: MessageSquare },
              { id: "payments" as const, label: `إيصالات السداد (${pendingPaymentsCount})`, Icon: CreditCard },
              { id: "registrations" as const, label: `تسجيلات العملاء (${pendingClientsCount} معلق)`, Icon: UserCheck },
              { id: "accounts" as const, label: "إدارة حسابات العملاء والقطاعات", Icon: UserCheck },
              { id: "whatsapp" as const, label: `الإشعارات (${pendingWaCount})`, Icon: MessageSquare },
              ...(canManageSettings
                ? [
                  { id: "payment_channels" as const, label: "قنوات وحسابات التحصيل", Icon: Wallet },
                  { id: "settings" as const, label: "تخصيص النماذج والإشعارات", Icon: Settings },
                ]
                : []),
            ]
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setSection(id)}
              className={`px-3 py-1.5 rounded-xl font-extrabold inline-flex items-center gap-1.5 transition ${activeSection === id
                ? "accent-bg shadow-sm"
                : "border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <LiveStoreLauncher
            isAr
            testId="portal-admin-live-store-btn"
            onToast={onToast}
          />
          {isSalesDesk && onOpenFullPortalAdmin && (
            <button
              type="button"
              data-testid="open-full-portal-admin-btn"
              onClick={() => onOpenFullPortalAdmin("catalog")}
              className="px-3 py-1.5 rounded-xl border border-indigo-300 dark:border-indigo-700 bg-indigo-50/70 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-200 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 text-[11px] font-extrabold inline-flex items-center gap-1.5 transition"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>إدارة البوابة والكتالوج والأسعار</span>
            </button>
          )}
          {activeSection === "requests" && (
            <>
              <button
                type="button"
                data-testid="staff-bulk-hide-completed-btn"
                onClick={() => void handleStaffBulkHide(false)}
                className="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-bold inline-flex items-center gap-1"
              >
                <EyeOff className="w-3.5 h-3.5" />
                <span>إخفاء جماعي للمكتمل/الملغى</span>
              </button>
              {selectedReqCount > 0 && (
                <button
                  type="button"
                  data-testid="staff-bulk-hide-selected-btn"
                  onClick={() => void handleStaffBulkHide(true)}
                  className="px-2.5 py-1.5 rounded-xl bg-slate-800 text-white text-[11px] font-bold inline-flex items-center gap-1"
                >
                  <EyeOff className="w-3.5 h-3.5" />
                  <span>إخفاء المحدد ({selectedReqCount})</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowHiddenStaffRequests((prev) => !prev)}
                className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold inline-flex items-center gap-1 ${showHiddenStaffRequests
                  ? "border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-200"
                  : "border-slate-300 dark:border-slate-700"
                  }`}
              >
                {showHiddenStaffRequests ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                <span>{showHiddenStaffRequests ? "إخفاء المخفية" : "عرض المخفية"}</span>
              </button>
            </>
          )}
          <button
            type="button"
            data-testid="portal-admin-toggle-test-filter"
            onClick={() => setHideTestRecords((prev) => !prev)}
            className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold ${hideTestRecords
              ? "border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"
              : "border-amber-400 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200"
              }`}
          >
            {hideTestRecords
              ? `عرض السجلات التجريبية (${totalHiddenTestCount})`
              : "إخفاء السجلات التجريبية"}
          </button>
          {lastRefreshedAt && (
            <span className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold">
              {formatRefreshTimestamp(lastRefreshedAt)}
            </span>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadAll(true)}
            className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>تحديث</span>
          </button>
        </div>
      </div>

      {/* SECTION 0: TENANT CATALOG, GRADING & PRICING BOARD */}
      {!isSalesDesk && activeSection === "catalog" && (
        <PortalCatalogBoardAdminSection
          formConfig={formCfg}
          hideTestRecords={hideTestRecords}
          onToast={onToast}
        />
      )}

      {/* SECTION 0B: PAYMENT RECEIPT VERIFICATION QUEUE */}
      {activeSection === "payments" && (
        <PortalAdminPaymentGateSection
          mode="payments"
          canManageChannels={canManageSettings}
          onToast={onToast}
          onChanged={() => loadAll(false)}
        />
      )}

      {/* SECTION 0C: TENANT PAYMENT CHANNELS SETUP */}
      {!isSalesDesk && activeSection === "payment_channels" && canManageSettings && (
        <PortalAdminPaymentGateSection
          mode="channels"
          canManageChannels={canManageSettings}
          onToast={onToast}
          onChanged={() => loadAll(false)}
        />
      )}

      {/* SECTION 0D: UNIFIED CLIENT PORTAL THREADS, 10MB ATTACHMENTS & SPREADSHEET IMPORT */}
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

      {/* SECTION 2: NEW CLIENT REGISTRATIONS */}
      {!isSalesDesk && activeSection === "accounts" && <ClientAccountsControlPanel onToast={onToast} signature={staffSignature} />}

      {!isSalesDesk && activeSection === "registrations" && (
        <div className="space-y-3">
          <div className="p-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 flex flex-wrap items-center justify-between gap-2">
            <div className="relative flex-1 min-w-[220px] max-w-md">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2" />
              <input id={`${formUid}-f27`} name="text_field_27" aria-label="بحث باسم العميل، الجوال، البريد، أو الاسم التجاري"
                type="text"
                value={clientsSearchInput}
                onChange={(e) => setClientsSearchInput(e.target.value)}
                placeholder="بحث باسم العميل، الجوال، البريد، أو الاسم التجاري..."
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pr-8 pl-3 py-1.5"
              />
            </div>
            <span className="text-[11px] font-bold text-slate-500">
              إجمالي المسجلين في البوابة: {clientsPagination.total}
              {unlinkedCustomers.length > 0 && (
                <span className="mr-2 text-amber-700 dark:text-amber-300">
                  • عملاء غير مربوطين: {unlinkedCustomers.length}
                </span>
              )}{" "}
              (صفحة {clientsPagination.page} من {clientsPagination.totalPages})
            </span>
          </div>

          {unlinkedCustomers.length > 0 && (
            <div
              data-testid="unlinked-customers-portal-callout"
              className="p-4 rounded-2xl border border-amber-300/80 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/25 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-black text-amber-900 dark:text-amber-200 text-xs">
                    عملاء في دليل الحسابات غير مربوطين ببوابة العملاء ({unlinkedCustomers.length})
                  </div>
                  <p className="text-[11px] text-amber-800/85 dark:text-amber-300/85 mt-0.5">
                    هؤلاء العملاء مسجلون في دليل العملاء (<bdi dir="ltr">COA 112190xxx</bdi>) بدون حساب دخول للبوابة بعد. يمكنك تفعيل وربط حساب البوابة مباشرة بنفس حساب الأستاذ والحد الائتماني دون إنشاء حساب مكرر.
                  </p>
                </div>
              </div>
              <div className="space-y-2">
                {unlinkedCustomers.map((uc) => (
                  <div
                    key={uc.id}
                    data-testid={`unlinked-customer-row-${uc.code}`}
                    className="p-3 rounded-xl border border-amber-200 dark:border-amber-800/70 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2.5"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-black text-xs text-slate-900 dark:text-slate-100">
                          {uc.nameAr}
                        </span>
                        <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                          {uc.code}
                        </span>
                        {uc.accountCode && (
                          <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300">
                            COA {uc.accountCode}
                          </span>
                        )}
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                          غير مربوط بالبوابة
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 flex flex-wrap gap-3">
                        <span>
                          هاتف: <bdi dir="ltr" className="font-mono font-bold">{uc.phone || "—"}</bdi>
                        </span>
                        <span>الحد الائتماني: {formatMoney(uc.creditLimit)}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <input id={String("fld-tenantclientportaladminpanel-1")} name="fld_tenantclientportaladminpanel_2"
                        type="email"
                        dir="ltr"
                        aria-label={`البريد الإلكتروني للعميل ${uc.nameAr}`}
                        placeholder="بريد إلكتروني (اختياري)"
                        value={provisionEmailByCust[uc.id] || ""}
                        onChange={(e) =>
                          setProvisionEmailByCust((prev) => ({
                            ...prev,
                            [uc.id]: e.target.value,
                          }))
                        }
                        className="w-48 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-[11px]"
                      />
                      <button
                        type="button"
                        data-testid={`portal-admin-provision-${uc.code}`}
                        disabled={provisionBusyCustId === uc.id || unlinkedLifecycleBusyId === uc.id}
                        onClick={() => void handleProvisionFromCustomer(uc)}
                        className="px-3 py-1.5 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1 disabled:opacity-50"
                      >
                        <UserCheck className="w-3.5 h-3.5" />
                        <span>
                          {provisionBusyCustId === uc.id
                            ? "جاري الربط والمزامنة..."
                            : "ربط / مزامنة حساب العميل"}
                        </span>
                      </button>
                      <button
                        type="button"
                        data-testid={`portal-admin-edit-unlinked-${uc.code}`}
                        disabled={unlinkedLifecycleBusyId === uc.id}
                        onClick={() =>
                          editingUnlinkedCustId === uc.id
                            ? setEditingUnlinkedCustId(null)
                            : startEditUnlinkedCustomer(uc)
                        }
                        className="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-bold text-[11px] disabled:opacity-50"
                      >
                        {editingUnlinkedCustId === uc.id ? "إلغاء التعديل" : "تعديل"}
                      </button>
                      <button
                        type="button"
                        data-testid={`portal-admin-archive-unlinked-${uc.code}`}
                        disabled={unlinkedLifecycleBusyId === uc.id}
                        onClick={() => void handleDeleteOrArchiveUnlinkedCustomer(uc, "ARCHIVE")}
                        className="px-2.5 py-1.5 rounded-xl border border-amber-400/80 text-amber-800 dark:text-amber-200 hover:bg-amber-50 dark:hover:bg-amber-950/40 font-bold text-[11px] disabled:opacity-50"
                      >
                        أرشفة
                      </button>
                      <button
                        type="button"
                        data-testid={`portal-admin-delete-unlinked-${uc.code}`}
                        disabled={unlinkedLifecycleBusyId === uc.id}
                        onClick={() => void handleDeleteOrArchiveUnlinkedCustomer(uc, "SAFE_DELETE")}
                        className="px-2.5 py-1.5 rounded-xl border border-rose-400/80 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-bold text-[11px] disabled:opacity-50"
                      >
                        حذف
                      </button>
                    </div>
                    {editingUnlinkedCustId === uc.id && (
                      <div className="w-full pt-2.5 mt-1 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-end gap-2">
                        <label className="flex flex-col gap-1 text-[11px] font-bold">
                          <span>اسم العميل</span>
                          <input
                            type="text"
                            value={unlinkedCustDraft.nameAr}
                            onChange={(e) =>
                              setUnlinkedCustDraft((prev) => ({ ...prev, nameAr: e.target.value }))
                            }
                            className="w-56 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-xs"
                          />
                        </label>
                        <label className="flex flex-col gap-1 text-[11px] font-bold">
                          <span>رقم الجوال</span>
                          <input
                            type="text"
                            dir="ltr"
                            value={unlinkedCustDraft.phone}
                            onChange={(e) =>
                              setUnlinkedCustDraft((prev) => ({ ...prev, phone: e.target.value }))
                            }
                            className="w-40 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-xs"
                          />
                        </label>
                        <label className="flex flex-col gap-1 text-[11px] font-bold">
                          <span>الحد الائتماني</span>
                          <input
                            type="number"
                            min={0}
                            dir="ltr"
                            value={unlinkedCustDraft.creditLimit}
                            onChange={(e) =>
                              setUnlinkedCustDraft((prev) => ({
                                ...prev,
                                creditLimit: e.target.value,
                              }))
                            }
                            className="w-32 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-xs"
                          />
                        </label>
                        <button
                          type="button"
                          disabled={unlinkedLifecycleBusyId === uc.id}
                          onClick={() => void handleSaveUnlinkedCustomer(uc)}
                          className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white font-extrabold text-[11px] disabled:opacity-50"
                        >
                          {unlinkedLifecycleBusyId === uc.id ? "جاري الحفظ..." : "حفظ التعديلات"}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {resetResultBanner && (
            <div
              data-testid="staff-client-reset-banner"
              className="p-4 rounded-2xl border border-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-black text-emerald-800 dark:text-emerald-200 flex items-center gap-1.5">
                  <KeyRound className="w-4 h-4" />
                  <span>تمت إعادة تعيين كلمة مرور العميل: {resetResultBanner.clientName}</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const text = `كلمة المرور المؤقتة للعميل ${resetResultBanner.clientName}: ${resetResultBanner.temporaryPassword}${resetResultBanner.resetCode ? ` | رمز الاستعادة: ${resetResultBanner.resetCode}` : ""
                        }`;
                      void navigator.clipboard?.writeText(text);
                      setCopiedResetFlag(true);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-emerald-300 text-[11px] font-bold inline-flex items-center gap-1"
                  >
                    {copiedResetFlag ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedResetFlag ? "تم النسخ" : "نسخ البيانات"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSection("whatsapp")}
                    className="px-3 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-extrabold inline-flex items-center gap-1"
                  >
                    <Send className="w-3 h-3" />
                    <span>مراجعة وإرسال مسودة الإشعار</span>
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap gap-4 text-xs">
                <span>
                  كلمة المرور المؤقتة:{" "}
                  <code dir="ltr" className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 font-mono font-black text-emerald-700 dark:text-emerald-300">
                    {resetResultBanner.temporaryPassword}
                  </code>
                </span>
                {resetResultBanner.resetCode && (
                  <span>
                    رمز التحقق (صالح 30 دقيقة):{" "}
                    <code dir="ltr" className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 font-mono font-black">
                      {resetResultBanner.resetCode}
                    </code>
                  </span>
                )}
              </div>
            </div>
          )}

          {visibleClients.length === 0 ? (
            <div className="p-6 rounded-2xl bg-slate-50 dark:bg-slate-800/40 text-center text-slate-500">
              لا توجد طلبات تسجيل عملاء عبر البوابة حالياً.
            </div>
          ) : (
            visibleClients.map((c, __idx0) => (
              <div
                key={c.id}
                className="p-4 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="flex items-start gap-3">
                  <SvgAvatar
                    char={c.avatarChar || c.fullName.trim().charAt(0) || "ع"}
                    avatarUrl={c.avatarUrl}
                    color={c.avatarColor || "#059669"}
                    size={42}
                    alt={c.fullName}
                  />
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-black text-sm">{c.fullName}</span>
                      {c.tradeName && <span className="text-slate-500">({c.tradeName})</span>}
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${c.status === "ACTIVE"
                          ? "bg-emerald-100 text-emerald-700"
                          : c.status === "PENDING_APPROVAL"
                            ? "bg-amber-100 text-amber-800"
                            : "bg-rose-100 text-rose-700"
                          }`}
                      >
                        {c.status}
                      </span>
                      {c.mustChangePassword && (
                        <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200 font-bold text-[10px]">
                          تغيير كلمة المرور مطلوب
                        </span>
                      )}
                      {c.linkedAccountCode && (
                        <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-emerald-50 text-emerald-700">
                          COA {c.linkedAccountCode}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 flex flex-wrap gap-3">
                      <span>هاتف: <bdi dir="ltr" className="font-mono font-bold">{c.phone}</bdi></span>
                      <span>البريد: <bdi dir="ltr">{c.email}</bdi></span>
                      <span>النوع: {c.clientType}</span>
                      <span>الاستلام: {c.preferredPickup}</span>
                      <span>الحد الائتماني: {formatMoney(c.creditLimit)}</span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!c.customerId && c.status !== "REJECTED" && (
                    <button
                      type="button"
                      data-testid={`staff-sync-client-${c.id}`}
                      disabled={syncBusyKey === c.id}
                      onClick={() =>
                        void handleSyncUnifiedClient({
                          key: c.id,
                          clientAccountId: c.id,
                          name: c.fullName,
                          phone: c.phone,
                        })
                      }
                      className="px-2.5 py-1.5 rounded-xl border border-emerald-400 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 font-extrabold inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <Globe className="w-3.5 h-3.5" />
                      <span>
                        {syncBusyKey === c.id
                          ? "جاري الربط..."
                          : "ربط / مزامنة حساب العميل"}
                      </span>
                    </button>
                  )}
                  {c.status !== "REJECTED" && (
                    <button
                      type="button"
                      data-testid={`staff-edit-client-${c.id}`}
                      disabled={linkedClientSaveBusyId === c.id}
                      onClick={() =>
                        editingLinkedClientId === c.id
                          ? setEditingLinkedClientId(null)
                          : startEditLinkedClient(c)
                      }
                      className="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-bold inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <span>{editingLinkedClientId === c.id ? "إلغاء التعديل" : "تعديل الاسم والجوال"}</span>
                    </button>
                  )}
                  {editingLinkedClientId === c.id && (
                    <div className="w-full pt-2.5 mt-1 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-end gap-2">
                      <label className="flex flex-col gap-1 text-[11px] font-bold">
                        <span>الاسم الكامل</span>
                        <input
                          type="text"
                          value={linkedClientDraft.fullName}
                          onChange={(e) =>
                            setLinkedClientDraft((prev) => ({ ...prev, fullName: e.target.value }))
                          }
                          className="w-56 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-xs"
                        />
                      </label>
                      <label className="flex flex-col gap-1 text-[11px] font-bold">
                        <span>الاسم التجاري (اختياري)</span>
                        <input
                          type="text"
                          value={linkedClientDraft.tradeName}
                          onChange={(e) =>
                            setLinkedClientDraft((prev) => ({ ...prev, tradeName: e.target.value }))
                          }
                          className="w-44 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-xs"
                        />
                      </label>
                      <label className="flex flex-col gap-1 text-[11px] font-bold">
                        <span>رقم الجوال</span>
                        <input
                          type="text"
                          dir="ltr"
                          value={linkedClientDraft.phone}
                          onChange={(e) =>
                            setLinkedClientDraft((prev) => ({ ...prev, phone: e.target.value }))
                          }
                          className="w-40 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-xs"
                        />
                      </label>
                      <button
                        type="button"
                        disabled={linkedClientSaveBusyId === c.id}
                        onClick={() => void handleSaveLinkedClientProfile(c.id)}
                        className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white font-extrabold text-[11px] disabled:opacity-50"
                      >
                        {linkedClientSaveBusyId === c.id ? "جاري الحفظ..." : "حفظ الاسم والجوال"}
                      </button>
                    </div>
                  )}
                  {c.status !== "REJECTED" && (
                    <button
                      type="button"
                      data-testid={`staff-reset-client-${c.id}`}
                      disabled={resetBusyClientId === c.id}
                      onClick={() => void handleStaffResetClientPassword(c)}
                      className="px-2.5 py-1.5 rounded-xl border border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 font-bold inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>{resetBusyClientId === c.id ? "جاري التعيين..." : "إعادة تعيين كلمة المرور"}</span>
                    </button>
                  )}

                  {c.status === "PENDING_APPROVAL" && (
                    <div className="flex flex-wrap items-center gap-2">
                      <select id={`${formUid}-f28-${__idx0}`} name={`select_field_28_${__idx0}`} aria-label="اختيار قيمة"
                        value={linkCustEdits[c.id] || ""}
                        onChange={(e) =>
                          setLinkCustEdits((prev) => ({ ...prev, [c.id]: e.target.value }))
                        }
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1"
                      >
                        <option value="">إنشاء بطاقة عميل جديدة (COA 112190xxx)</option>
                        {availableCustomers.map((ac) => (
                          <option key={ac.id} value={ac.id}>
                            ربط بـ: {ac.nameAr} ({ac.phone})
                          </option>
                        ))}
                      </select>
                      <input id={`${formUid}-f29-${__idx0}`} name={`number_field_29_${__idx0}`} aria-label="الحد الائتماني"
                        type="number"
                        min="0"
                        placeholder="الحد الائتماني"
                        value={creditEdits[c.id] ?? "0"}
                        onChange={(e) =>
                          setCreditEdits((prev) => ({ ...prev, [c.id]: e.target.value }))
                        }
                        className="w-28 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => void handleReviewClient(c.id, "APPROVE")}
                        className="px-3 py-1.5 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>اعتماد وتفعيل</span>
                      </button>
                      <ActionOverflowMenu
                        size="sm"
                        align="end"
                        items={[
                          {
                            id: "reject-client",
                            label: "رفض طلب التسجيل",
                            icon: <XCircle className="w-3.5 h-3.5" />,
                            tone: "danger",
                            confirmTitle: `رفض العميل (${c.fullName})`,
                            confirmMessage: "هل تريد رفض طلب تسجيل هذا العميل؟",
                            onClick: () => handleReviewClient(c.id, "REJECT"),
                          },
                        ]}
                      />
                    </div>
                  )}
                  {c.status === "ACTIVE" && (
                    <ActionOverflowMenu
                      size="sm"
                      align="end"
                      items={[
                        {
                          id: "suspend-client",
                          label: "تعليق الحساب مؤقتاً",
                          icon: <XCircle className="w-3.5 h-3.5" />,
                          tone: "warning",
                          confirmTitle: `تعليق حساب (${c.fullName})`,
                          confirmMessage: "لن يتمكن العميل من تسجيل الدخول حتى إعادة التفعيل.",
                          onClick: () => handleReviewClient(c.id, "SUSPEND"),
                        },
                      ]}
                    />
                  )}
                </div>
              </div>
            ))
          )}
          {clientsPagination.totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <span className="text-[11px] text-slate-500">
                صفحة {clientsPagination.page} من {clientsPagination.totalPages} (إجمالي {clientsPagination.total} عميل)
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={clientsPagination.page <= 1}
                  onClick={() => setClientsPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold disabled:opacity-40"
                >
                  السابق
                </button>
                <button
                  type="button"
                  disabled={!clientsPagination.hasMore}
                  onClick={() => setClientsPage((p) => p + 1)}
                  className="px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold disabled:opacity-40"
                >
                  التالي
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* SECTION 3: WHATSAPP APPROVAL & EDIT-BEFORE-SEND QUEUE */}
      {activeSection === "whatsapp" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <select id={`${formUid}-f30`} name="select_field_30" aria-label="اختيار حالة الرسائل"
              value={waStatusFilter}
              onChange={(e) => setWaStatusFilter(e.target.value)}
              className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 font-bold"
            >
              <option value="PENDING_APPROVAL">بانتظار الاعتماد والتعديل قبل الإرسال</option>
              <option value="QUEUED">في طابور الإرسال التلقائي (QUEUED)</option>
              <option value="SENT">مُرسلة عبر البوابة (SENT)</option>
              <option value="APPROVED_SENT">معتمدة ومُرسلة (APPROVED_SENT)</option>
              <option value="DELIVERED">تم التوصيل (DELIVERED)</option>
              <option value="READ">تمت القراءة (READ)</option>
              <option value="DISPATCHED_LINK">تم الفتح عبر الرابط المباشر</option>
              <option value="RECEIVED">رسائل واردة (INBOUND)</option>
              <option value="FAILED">فشل الإرسال (FAILED)</option>
              <option value="SKIPPED">المتجاهلة</option>
              <option value="ALL">جميع المسودات والرسائل</option>
            </select>
          </div>

          {visibleWaDrafts.length === 0 ? (
            <div className="p-6 rounded-2xl bg-slate-50 dark:bg-slate-800/40 text-center text-slate-500">
              لا توجد رسائل في قائمة اعتماد وإرسال الإشعارات ضمن هذا الفلتر.
            </div>
          ) : (
            visibleWaDrafts.map((d, __idx0) => {
              const currentText =
                waEdits[d.id] !== undefined ? waEdits[d.id] : d.finalMessageText;
              const canAct = d.status === "PENDING_APPROVAL" || d.status === "FAILED";
              return (
                <div
                  key={d.id}
                  className="p-4 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-bold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                        <bdi dir="ltr">{d.draftNumber}</bdi>
                      </span>
                      <span className="font-black text-sm">{d.recipientName}</span>
                      <bdi dir="ltr" className="font-mono text-emerald-700 dark:text-emerald-300 font-bold">
                        +{d.recipientPhone}
                      </bdi>
                      <span className="px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-200 font-bold text-[10px]">
                        {d.eventType}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 font-bold text-[10px]">
                        {d.status}
                      </span>
                      {d.direction && (
                        <span
                          className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${
                            d.direction === "INBOUND"
                              ? "bg-teal-100 text-teal-800 dark:bg-teal-950/50 dark:text-teal-300"
                              : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                          }`}
                        >
                          {d.direction === "INBOUND" ? "وارد" : "صادر"}
                        </span>
                      )}
                      {d.externalMessageId && (
                        <span className="font-mono text-[10px] text-slate-400">
                          ID: <bdi dir="ltr">{d.externalMessageId}</bdi>
                        </span>
                      )}
                      {typeof d.retryCount === "number" && d.retryCount > 0 && (
                        <span className="font-mono text-[10px] text-amber-600">
                          retries: {d.retryCount}
                        </span>
                      )}
                      <span className="font-mono text-slate-400 text-[10px] inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        <bdi dir="ltr">{d.createdAtDisplay || formatIsoToDmyTime(d.createdAt)}</bdi>
                      </span>
                      {d.sentAt && (
                        <span className="font-mono text-emerald-600 dark:text-emerald-400 text-[10px]">
                          أُرسلت: <bdi dir="ltr">{d.sentAtDisplay || formatIsoToDmyTime(d.sentAt)}</bdi>
                        </span>
                      )}
                      {d.deliveredAtDisplay && (
                        <span className="font-mono text-sky-600 dark:text-sky-400 text-[10px]">
                          توصيل: <bdi dir="ltr">{d.deliveredAtDisplay}</bdi>
                        </span>
                      )}
                      {d.readAtDisplay && (
                        <span className="font-mono text-indigo-600 dark:text-indigo-400 text-[10px]">
                          قراءة: <bdi dir="ltr">{d.readAtDisplay}</bdi>
                        </span>
                      )}
                    </div>
                    {d.approvedByName && (
                      <span className="text-[10px] text-slate-400">
                        بواسطة: {d.approvedByName}
                      </span>
                    )}
                  </div>

                  {d.lastError && (
                    <div className="p-2 rounded-lg bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-[11px] text-rose-700 dark:text-rose-300 font-semibold">
                      خطأ البوابة: <bdi dir="ltr">{d.lastError}</bdi>
                    </div>
                  )}

                  <textarea id={`${formUid}-f31-${__idx0}`} name={`textarea_field_31_${__idx0}`} aria-label="إدخال نص"
                    rows={4}
                    disabled={!canAct}
                    value={currentText}
                    onChange={(e) =>
                      setWaEdits((prev) => ({ ...prev, [d.id]: e.target.value }))
                    }
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 p-2.5 text-xs leading-relaxed disabled:opacity-75"
                  />

                  {canAct && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setWaEdits((prev) => ({ ...prev, [d.id]: d.originalMessageText }))
                        }
                        className="text-slate-500 hover:underline font-bold"
                      >
                        استعادة النص الأصلي
                      </button>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleSkipWhatsApp(d)}
                          className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold"
                        >
                          تجاهل
                        </button>
                        {d.status === "FAILED" && (
                          <button
                            type="button"
                            onClick={() => void handleRetryWhatsApp(d)}
                            className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold inline-flex items-center gap-1"
                          >
                            <RefreshCw className="w-3 h-3" />
                            <span>إعادة المحاولة</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleApproveAndSendWhatsApp(d)}
                          className="px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold inline-flex items-center gap-1.5"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>اعتماد وإرسال</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* SECTION 4: TENANT FORM & PER-TENANT WHATSAPP SETTINGS */}
      {!isSalesDesk && activeSection === "settings" && canManageSettings && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {formCfg && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const res = await fetch("/api/portal-admin/form-config", {
                  method: "PUT",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ formConfig: formCfg }),
                });
                const data = (await res.json()) as { message?: string; error?: string };
                onToast(res.ok ? data.message || "✅ تم حفظ إعدادات النماذج" : data.error || "تعذر الحفظ");
              }}
              className="p-4 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-3"
            >
              <h4 className="font-black text-sm">إعدادات نماذج بوابة العملاء</h4>
              <div>
                <label htmlFor={`${formUid}-f4`} className="block font-bold mb-1">سياسة اعتماد العملاء الجدد</label>
                <select id={`${formUid}-f4`} name="select_field_4"
                  value={formCfg.approvalPolicy}
                  onChange={(e) =>
                    setFormCfg({
                      ...formCfg,
                      approvalPolicy: e.target.value === "AUTO" ? "AUTO" : "MANUAL",
                    })
                  }
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-bold"
                >
                  <option value="MANUAL">اعتماد يدوي من موظف المنشأة (موصى به)</option>
                  <option value="AUTO">تفعيل تلقائي فور التسجيل</option>
                </select>
              </div>
              <div>
                <label htmlFor={`${formUid}-f5`} className="block font-bold mb-1">عنوان نموذج الطلب</label>
                <input id={`${formUid}-f5`} name="text_field_5"
                  type="text"
                  value={formCfg.requestHeadingAr}
                  onChange={(e) => setFormCfg({ ...formCfg, requestHeadingAr: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
              <label className="inline-flex items-center gap-2 cursor-pointer font-bold">
                <input id={`${formUid}-f32`} name="checkbox_field_32"
                  type="checkbox"
                  checked={formCfg.allowCustomPickup}
                  onChange={(e) => setFormCfg({ ...formCfg, allowCustomPickup: e.target.checked })}
                />
                <span>السماح بإدخال موقع استلام مخصص (أخرى)</span>
              </label>
              <label htmlFor={`${formUid}-f33`} className="inline-flex items-center gap-2 cursor-pointer font-bold">
                <input id={`${formUid}-f33`} name="checkbox_field_33"
                  type="checkbox"
                  checked={formCfg.allowUnlistedItems}
                  onChange={(e) => setFormCfg({ ...formCfg, allowUnlistedItems: e.target.checked })}
                />
                <span>السماح بطلب أصناف غير مدرجة بالكتالوج</span>
              </label>
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
                <div className="font-bold text-rose-700 dark:text-rose-300">
                  ضوابط الائتمان والمتأخرات في بوابة العملاء / Portal Credit &amp; Overdue Controls
                </div>
                <label
                  htmlFor={`${formUid}-block-credit-limit`}
                  className="flex items-center gap-2 cursor-pointer font-bold"
                >
                  <input
                    id={`${formUid}-block-credit-limit`}
                    name="blockPortalOrdersOnCreditLimit"
                    type="checkbox"
                    checked={Boolean(formCfg.blockPortalOrdersOnCreditLimit)}
                    onChange={(e) =>
                      setFormCfg({ ...formCfg, blockPortalOrdersOnCreditLimit: e.target.checked })
                    }
                  />
                  <span>
                    منع إرسال طلبات البوابة عند تجاوز الحد الائتماني للعميل (Block orders on credit limit exceeded)
                  </span>
                </label>
                <label
                  htmlFor={`${formUid}-block-overdue-invoices`}
                  className="flex items-center gap-2 cursor-pointer font-bold"
                >
                  <input
                    id={`${formUid}-block-overdue-invoices`}
                    name="blockPortalOrdersOnOverdueInvoices"
                    type="checkbox"
                    checked={Boolean(formCfg.blockPortalOrdersOnOverdueInvoices)}
                    onChange={(e) =>
                      setFormCfg({ ...formCfg, blockPortalOrdersOnOverdueInvoices: e.target.checked })
                    }
                  />
                  <span>
                    منع إرسال طلبات البوابة عند وجود فواتير متأخرة السداد (Block orders on overdue invoices)
                  </span>
                </label>
              </div>
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
                <div className="font-bold">تسعير الوحدات الافتراضي في البوابة (اختياري)</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {formCfg.unitOptions.map((u, idx) => (
                    <div
                      key={u.code}
                      className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-700 px-2.5 py-1.5"
                    >
                      <span className="font-bold truncate">{u.labelAr}</span>
                      <input id={`${formUid}-f34-${idx}`} name={`number_field_34_${idx}`} aria-label="السعر الافتراضي"
                        type="number"
                        step="any"
                        min="0"
                        placeholder="السعر الافتراضي"
                        value={u.defaultUnitPrice ? String(u.defaultUnitPrice) : ""}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          const nextUnits = formCfg.unitOptions.map((item, i) =>
                            i === idx
                              ? { ...item, defaultUnitPrice: Number.isFinite(v) && v > 0 ? v : undefined }
                              : item
                          );
                          setFormCfg({ ...formCfg, unitOptions: nextUnits });
                        }}
                        className="w-28 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-mono text-xs"
                      />
                    </div>
                  ))}
                </div>
              </div>

              {/* Commercial Request Form Customization */}
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-3">
                <div className="font-black text-slate-800 dark:text-slate-100">
                  تخصيص نموذج طلبات القطاع التجاري
                </div>
                {(["COMMERCIAL"] as const).map((secKey, __idx0) => {
                  const secLabel = "القطاع التجاري";
                  const currentSec = formCfg.sectorForms?.[secKey] || {
                    headingAr: "طلب تجاري (جملة / تجزئة)",
                    subtitleAr: "",
                    allowUnlistedItems: true,
                    customFields: [] as Array<{
                      key: string;
                      labelAr: string;
                      required?: boolean;
                      type?: "text" | "number" | "select";
                      options?: string[];
                      placeholder?: string;
                    }>,
                  };
                  const updateSec = (patch: Partial<typeof currentSec>) =>
                    setFormCfg({
                      ...formCfg,
                      sectorForms: {
                        HARVEST: formCfg.sectorForms?.HARVEST || {
                          headingAr: "طلب بضاعة جديدة",
                          subtitleAr: "",
                          allowUnlistedItems: true,
                          customFields: [],
                        },
                        COMMERCIAL: { ...currentSec, ...patch },
                      },
                    });
                  return (
                    <div
                      key={secKey}
                      className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-black text-xs">{secLabel}</span>
                        <label className="inline-flex items-center gap-1.5 text-[11px] font-bold cursor-pointer">
                          <input id={`${formUid}-f35-${__idx0}`} name={`checkbox_field_35_${__idx0}`}
                            type="checkbox"
                            checked={currentSec.allowUnlistedItems !== false}
                            onChange={(e) => updateSec({ allowUnlistedItems: e.target.checked })}
                          />
                          <span>السماح بأصناف غير مدرجة بالكتالوج</span>
                        </label>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input id={`${formUid}-f36-${__idx0}`} name={`text_field_36_${__idx0}`} aria-label={`عنوان نموذج ${secLabel}`}
                          type="text"
                          value={currentSec.headingAr}
                          onChange={(e) => updateSec({ headingAr: e.target.value })}
                          placeholder={`عنوان نموذج ${secLabel}`}
                          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                        />
                        <input id={`${formUid}-f37-${__idx0}`} name={`text_field_37_${__idx0}`} aria-label={`وصف مختصر لنموذج ${secLabel}`}
                          type="text"
                          value={currentSec.subtitleAr}
                          onChange={(e) => updateSec({ subtitleAr: e.target.value })}
                          placeholder={`وصف مختصر لنموذج ${secLabel}`}
                          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-bold text-slate-500">
                            الحقول المخصصة ({currentSec.customFields.length})
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              updateSec({
                                customFields: [
                                  ...currentSec.customFields,
                                  {
                                    key: `field_${Date.now().toString(36)}`,
                                    labelAr: "حقل إضافي",
                                    type: "text",
                                    required: false,
                                  },
                                ],
                              })
                            }
                            className="px-2 py-0.5 rounded-lg border border-emerald-400 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold"
                          >
                            + إضافة حقل لـ {secLabel}
                          </button>
                        </div>
                        {currentSec.customFields.map((cf, cfIdx) => (
                          <div key={cf.key} className="grid grid-cols-1 sm:grid-cols-4 gap-1.5 items-center">
                            <input id={`${formUid}-f38-${__idx0}-${cfIdx}`} name={`text_field_38_${__idx0}_${cfIdx}`} aria-label="اسم الحقل بالعربية"
                              type="text"
                              value={cf.labelAr}
                              onChange={(e) => {
                                const nextFields = currentSec.customFields.map((f, i) =>
                                  i === cfIdx ? { ...f, labelAr: e.target.value } : f
                                );
                                updateSec({ customFields: nextFields });
                              }}
                              placeholder="اسم الحقل بالعربية"
                              className="sm:col-span-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] font-bold"
                            />
                            <select id={`${formUid}-f39-${__idx0}-${cfIdx}`} name={`select_field_39_${__idx0}_${cfIdx}`} aria-label="اختيار قيمة"
                              value={cf.type || "text"}
                              onChange={(e) => {
                                const nextType: "text" | "number" | "select" =
                                  e.target.value === "number"
                                    ? "number"
                                    : e.target.value === "select"
                                      ? "select"
                                      : "text";
                                const nextFields = currentSec.customFields.map((f, i) =>
                                  i === cfIdx ? { ...f, type: nextType } : f
                                );
                                updateSec({ customFields: nextFields });
                              }}
                              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px]"
                            >
                              <option value="text">نص</option>
                              <option value="number">رقم</option>
                              <option value="select">قائمة اختيارات</option>
                            </select>
                            <div className="flex items-center justify-between gap-2">
                              <label className="inline-flex items-center gap-1 text-[10px] font-bold">
                                <input id={`${formUid}-f40-${__idx0}-${cfIdx}`} name={`checkbox_field_40_${__idx0}_${cfIdx}`}
                                  type="checkbox"
                                  checked={Boolean(cf.required)}
                                  onChange={(e) => {
                                    const nextFields = currentSec.customFields.map((f, i) =>
                                      i === cfIdx ? { ...f, required: e.target.checked } : f
                                    );
                                    updateSec({ customFields: nextFields });
                                  }}
                                />
                                <span>إلزامي</span>
                              </label>
                              <button
                                type="button"
                                onClick={() =>
                                  updateSec({
                                    customFields: currentSec.customFields.filter((_, i) => i !== cfIdx),
                                  })
                                }
                                className="text-rose-600 text-[10px] font-bold hover:underline"
                              >
                                حذف
                              </button>
                            </div>
                            {cf.type === "select" && (
                              <input id={`${formUid}-f41-${__idx0}-${cfIdx}`} name={`text_field_41_${__idx0}_${cfIdx}`} aria-label="خيارات القائمة مفصولة بفاصلة (مثال: عاجل، عادي)"
                                type="text"
                                value={(cf.options || []).join("، ")}
                                onChange={(e) => {
                                  const opts = e.target.value
                                    .split(/[,،]+/)
                                    .map((x) => x.trim())
                                    .filter(Boolean);
                                  const nextFields = currentSec.customFields.map((f, i) =>
                                    i === cfIdx ? { ...f, options: opts } : f
                                  );
                                  updateSec({ customFields: nextFields });
                                }}
                                placeholder="خيارات القائمة مفصولة بفاصلة (مثال: عاجل، عادي)"
                                className="sm:col-span-4 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px]"
                              />
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div>
                <button type="submit" className="px-4 py-2 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1.5">
                  <Save className="w-3.5 h-3.5" />
                  <span>حفظ إعدادات النماذج</span>
                </button>
              </div>
            </form>
          )}

          {waSettings && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const res = await fetch("/api/whatsapp-outbox", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    action: "SAVE_SETTINGS",
                    provider: waSettings.provider,
                    dispatchPolicy: waSettings.dispatchPolicy,
                    gatewayUrl: waSettings.gatewayUrl,
                    phoneNumberId: waSettings.phoneNumberId,
                    twilioAccountSid: waSettings.twilioAccountSid,
                    senderPhone: waSettings.senderPhone,
                    defaultCountryCode: waSettings.defaultCountryCode,
                    apiToken: waApiTokenInput.trim() || undefined,
                    webhookSecret: waWebhookSecretInput.trim() || undefined,
                    verifyToken: waVerifyTokenInput.trim() || undefined,
                    isActive: waSettings.provider !== "DISABLED",
                  }),
                });
                const data = (await res.json()) as {
                  settings?: TenantWhatsAppSettingsPublic;
                  message?: string;
                  error?: string;
                };
                if (res.ok && data.settings) {
                  setWaSettings(data.settings);
                  setWaApiTokenInput("");
                  setWaWebhookSecretInput("");
                  setWaVerifyTokenInput("");
                }
                onToast(res.ok ? data.message || "✅ تم حفظ إعدادات الإشعارات" : data.error || "تعذر الحفظ");
              }}
              className="p-4 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-3"
            >
              <h4 className="font-black text-sm">إعدادات بوابة الواتساب المعزولة للمنشأة</h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label htmlFor={`${formUid}-f6`} className="block font-bold mb-1">قناة الإرسال</label>
                  <select id={`${formUid}-f6`} name="select_field_6"
                    value={waSettings.provider}
                    onChange={(e) =>
                      setWaSettings({
                        ...waSettings,
                        provider: e.target.value as TenantWhatsAppSettingsPublic["provider"],
                      })
                    }
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-bold"
                  >
                    <option value="DISABLED">معطل (DISABLED)</option>
                    <option value="WHATSAPP_WEB_LINK">رابط الإرسال المباشر (WHATSAPP_WEB_LINK)</option>
                    <option value="META_CLOUD_API">Meta WhatsApp Cloud API</option>
                    <option value="TWILIO_WHATSAPP">Twilio WhatsApp</option>
                    <option value="CUSTOM_WEBHOOK">Webhook / مزود خاص للمنشأة</option>
                    {waSettings.provider === "CLOUD_API" && (
                      <option value="CLOUD_API">Cloud API (Legacy)</option>
                    )}
                  </select>
                </div>
                <div>
                  <label htmlFor={`${formUid}-f6b`} className="block font-bold mb-1">سياسة الإرسال</label>
                  <select id={`${formUid}-f6b`} name="waDispatchPolicy"
                    value={waSettings.dispatchPolicy || "MANUAL_REVIEW_QUEUE"}
                    onChange={(e) =>
                      setWaSettings({
                        ...waSettings,
                        dispatchPolicy: e.target.value as TenantWhatsAppSettingsPublic["dispatchPolicy"],
                      })
                    }
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-bold"
                  >
                    <option value="MANUAL_REVIEW_QUEUE">مراجعة يدوية قبل الإرسال (MANUAL_REVIEW_QUEUE)</option>
                    <option value="AUTO_EVENT_RULES">إرسال تلقائي عند تحقق الأحداث (AUTO_EVENT_RULES)</option>
                  </select>
                </div>
              </div>
              {waSettings.provider !== "WHATSAPP_WEB_LINK" && waSettings.provider !== "DISABLED" && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label htmlFor={`${formUid}-f7`} className="block font-bold mb-1">رابط البوابة / Gateway URL (اختياري لـ Meta/Twilio)</label>
                      <input id={`${formUid}-f7`} name="url_field_7"
                        type="url"
                        dir="ltr"
                        value={waSettings.gatewayUrl}
                        onChange={(e) => setWaSettings({ ...waSettings, gatewayUrl: e.target.value })}
                        className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-right"
                      />
                    </div>
                    {waSettings.provider === "TWILIO_WHATSAPP" ? (
                      <div>
                        <label htmlFor={`${formUid}-f7b`} className="block font-bold mb-1">Twilio Account SID</label>
                        <input id={`${formUid}-f7b`} name="twilioAccountSid"
                          type="text"
                          dir="ltr"
                          value={waSettings.twilioAccountSid || ""}
                          onChange={(e) => setWaSettings({ ...waSettings, twilioAccountSid: e.target.value })}
                          placeholder="ACxxxxxxxxxxxxxxxx"
                          className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-right font-mono"
                        />
                      </div>
                    ) : (
                      <div>
                        <label htmlFor={`${formUid}-f7c`} className="block font-bold mb-1">Meta Phone Number ID</label>
                        <input id={`${formUid}-f7c`} name="phoneNumberId"
                          type="text"
                          dir="ltr"
                          value={waSettings.phoneNumberId || ""}
                          onChange={(e) => setWaSettings({ ...waSettings, phoneNumberId: e.target.value })}
                          placeholder="123456789012345"
                          className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-right font-mono"
                        />
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <label htmlFor={`${formUid}-f8`} className="block font-bold mb-1">
                        مفتاح API {waSettings.hasApiToken ? `(${waSettings.maskedApiToken})` : ""}
                      </label>
                      <input id={`${formUid}-f8`} name="password_field_8"
                        type="password"
                        dir="ltr"
                        value={waApiTokenInput}
                        onChange={(e) => setWaApiTokenInput(e.target.value)}
                        placeholder="اتركه فارغاً للإبقاء على الحالي"
                        className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-right"
                      />
                    </div>
                    <div>
                      <label htmlFor={`${formUid}-f8b`} className="block font-bold mb-1">
                        Webhook HMAC Secret {waSettings.hasWebhookSecret ? `(${waSettings.maskedWebhookSecret})` : ""}
                      </label>
                      <input id={`${formUid}-f8b`} name="waWebhookSecret"
                        type="password"
                        dir="ltr"
                        value={waWebhookSecretInput}
                        onChange={(e) => setWaWebhookSecretInput(e.target.value)}
                        placeholder="للتحقق من تواقيع الويب هوك"
                        className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-right"
                      />
                    </div>
                    <div>
                      <label htmlFor={`${formUid}-f8c`} className="block font-bold mb-1">
                        Verify Token {waSettings.hasVerifyToken ? `(${waSettings.maskedVerifyToken})` : ""}
                      </label>
                      <input id={`${formUid}-f8c`} name="waVerifyToken"
                        type="password"
                        dir="ltr"
                        value={waVerifyTokenInput}
                        onChange={(e) => setWaVerifyTokenInput(e.target.value)}
                        placeholder="hub.verify_token"
                        className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-right"
                      />
                    </div>
                  </div>
                  {waSettings.webhookPath && (
                    <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="font-bold">رابط Webhook الوارد:</span>
                      <code dir="ltr" className="font-mono text-indigo-700 dark:text-indigo-300 break-all">
                        {typeof window !== "undefined" ? `${window.location.origin}${waSettings.webhookPath}` : waSettings.webhookPath}
                      </code>
                    </div>
                  )}
                </>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label htmlFor={`${formUid}-f9`} className="block font-bold mb-1">رقم المرسل</label>
                  <PhoneContactInput id={`${formUid}-f9`} name="phonecontactinput_field_9"
                    format="whatsapp_digits"
                    value={waSettings.senderPhone}
                    onChange={(val) => setWaSettings({ ...waSettings, senderPhone: val })}
                    fallbackContacts={clients.map((c) => ({
                      id: c.id,
                      name: c.fullName,
                      phone: c.phone,
                      subtitle: c.linkedCustomerCode || c.preferredPickup,
                    }))}
                    placeholder="967770000000"
                    inputClassName="flex-1 min-w-0 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-right font-mono"
                  />
                </div>
                <div>
                  <label htmlFor={`${formUid}-f10`} className="block font-bold mb-1">رمز الدولة الافتراضي</label>
                  <input id={`${formUid}-f10`} name="text_field_10"
                    type="text"
                    dir="ltr"
                    value={waSettings.defaultCountryCode}
                    onChange={(e) =>
                      setWaSettings({ ...waSettings, defaultCountryCode: e.target.value })
                    }
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-right font-mono"
                  />
                </div>
              </div>
              <button type="submit" className="px-4 py-2 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1.5">
                <Save className="w-3.5 h-3.5" />
                <span>حفظ إعدادات الإشعارات</span>
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
