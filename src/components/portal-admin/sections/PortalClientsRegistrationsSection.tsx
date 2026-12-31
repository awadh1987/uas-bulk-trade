"use client";

import { useId, useState } from "react";
import {
  Check,
  CheckCircle2,
  Copy,
  Globe,
  KeyRound,
  Search,
  Send,
  UserCheck,
  XCircle,
} from "lucide-react";
import { ActionOverflowMenu } from "@/components/ActionOverflowMenu";
import { ClientAccountsControlPanel } from "@/components/portal-admin/ClientAccountsControlPanel";
import { SvgAvatar } from "@/components/SvgAvatar";
import { useConfirmAction } from "@/components/ui/useConfirmAction";
import { sanitizeHeaderValue } from "@/lib/apiClient";
import { formatMoney } from "@/lib/uiFormatters";
import type { PaymentPaginationMeta } from "@/components/client-portal/ClientPaymentsSection";
import type {
  AvailableCustomerOption,
  StaffClientAccount,
  UnifiedClientOption,
  UnlinkedCustomerOption,
} from "@/components/portal-admin/sections/portalAdminTypes";

export interface PortalClientsRegistrationsSectionProps {
  activeSection: "accounts" | "registrations";
  isSalesDesk: boolean;
  staffSignature?: string;
  setSection: (s: "whatsapp" | "requests" | "registrations" | "payments") => void;
  visibleClients: StaffClientAccount[];
  availableCustomers: AvailableCustomerOption[];
  unlinkedCustomers: UnlinkedCustomerOption[];
  unifiedClients: UnifiedClientOption[];
  clientsSearchInput: string;
  setClientsSearchInput: (v: string) => void;
  setClientsPage: (fn: (p: number) => number) => void;
  clientsPagination: PaymentPaginationMeta;
  loadAll: (manual?: boolean) => Promise<void>;
  onRefreshState?: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function PortalClientsRegistrationsSection({
  activeSection,
  isSalesDesk,
  staffSignature,
  setSection,
  visibleClients,
  availableCustomers,
  unlinkedCustomers,
  unifiedClients,
  clientsSearchInput,
  setClientsSearchInput,
  setClientsPage,
  clientsPagination,
  loadAll,
  onRefreshState,
  onToast,
}: Readonly<PortalClientsRegistrationsSectionProps>) {
  const formUid = useId();
  const { confirmAction, confirmDialog } = useConfirmAction("rtl");
  const visibleUnifiedClients = unifiedClients;
  void visibleUnifiedClients;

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
          ...(staffSignature ? { "x-uas-signature": sanitizeHeaderValue(staffSignature) } : {}),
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
          ...(staffSignature ? { "x-uas-signature": sanitizeHeaderValue(staffSignature) } : {}),
        },
        body: JSON.stringify({
          id: uc.id,
          nameAr: cleanName,
          phone: unlinkedCustDraft.phone.trim(),
          creditLimit: Math.max(0, Number(unlinkedCustDraft.creditLimit || 0)),
        }),
      });
      const data = (await res.json()) as { success?: boolean; ok?: boolean; error?: string };
      if (!res.ok || !(data.success || data.ok)) {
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
        : await confirmAction({
            title: mode === "ARCHIVE" ? "أرشفة العميل" : "حذف أو أرشفة العميل",
            description:
              mode === "ARCHIVE"
                ? `هل تريد أرشفة العميل "${uc.nameAr}" (${uc.code}) وإيقاف الترحيل على حساب الأستاذ المرتبط؟`
                : `هل تريد حذف العميل "${uc.nameAr}" (${uc.code})؟ (سيتم الحذف النهائي إذا لم تكن هناك فواتير أو قيود، أو الأرشفة تلقائياً لحماية السجلات المحاسبية)`,
            confirmLabel: mode === "ARCHIVE" ? "أرشفة" : "حذف / أرشفة",
            cancelLabel: "إلغاء",
            tone: mode === "ARCHIVE" ? "warning" : "danger",
          });
    if (!confirmed) return;

    setUnlinkedLifecycleBusyId(uc.id);
    try {
      const res = await fetch(
        `/api/sales/customers?id=${encodeURIComponent(uc.id)}&action=${mode}`,
        {
          method: "DELETE",
          headers: {
            "Content-Type": "application/json",
            ...(staffSignature ? { "x-uas-signature": sanitizeHeaderValue(staffSignature) } : {}),
          },
          body: JSON.stringify({ id: uc.id, action: mode }),
        }
      );
      const data = (await res.json()) as {
        success?: boolean;
        ok?: boolean;
        actionTaken?: string;
        message?: string;
        error?: string;
      };
      if (!res.ok || !(data.success || data.ok)) {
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
    const confirmed = await confirmAction({
      title: "إعادة تعيين كلمة مرور العميل",
      description: `هل تريد إعادة تعيين كلمة مرور العميل (${client.fullName})؟ سيتم إنهاء جلساته الحالية وإلزامه بتغيير كلمة المرور عند الدخول وتجهيز إشعار للمراجعة.`,
      confirmLabel: "إعادة تعيين",
      cancelLabel: "إلغاء",
      tone: "warning",
    });
    if (!confirmed) return;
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


  return (
    <>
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

      {confirmDialog}
    </>
  );
}
