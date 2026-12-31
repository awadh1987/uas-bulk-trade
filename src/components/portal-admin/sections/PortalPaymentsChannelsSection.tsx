"use client";

import { useId, useState } from "react";
import {
  Clock,
  RefreshCw,
  Save,
  Send,
} from "lucide-react";
import { PhoneContactInput } from "@/components/PhoneContactInput";
import { PortalAdminPaymentGateSection } from "@/components/portal-admin/PortalAdminPaymentGateSection";
import { openExternalOrWhatsApp } from "@/lib/nativeBridge";
import { formatIsoToDmyTime } from "@/lib/uiFormatters";
import type { TenantFormConfig } from "@/lib/clientPortal/portalConfig";
import type { TenantWhatsAppSettingsPublic } from "@/lib/whatsapp/outboxService";
import type { StaffClientAccount, WhatsAppDraftRecord } from "@/components/portal-admin/sections/portalAdminTypes";

export interface PortalPaymentsChannelsSectionProps {
  activeSection: "payments" | "payment_channels" | "whatsapp" | "settings";
  isSalesDesk: boolean;
  canManageSettings: boolean;
  visibleWaDrafts: WhatsAppDraftRecord[];
  clients: StaffClientAccount[];
  waStatusFilter: string;
  setWaStatusFilter: (v: string) => void;
  waSettings: TenantWhatsAppSettingsPublic | null;
  setWaSettings: (v: TenantWhatsAppSettingsPublic) => void;
  formCfg: TenantFormConfig | null;
  setFormCfg: (v: TenantFormConfig) => void;
  loadAll: (manual?: boolean) => Promise<void>;
  onToast: (msg: string) => void;
}

export function PortalPaymentsChannelsSection({
  activeSection,
  isSalesDesk,
  canManageSettings,
  visibleWaDrafts,
  clients,
  waStatusFilter,
  setWaStatusFilter,
  waSettings,
  setWaSettings,
  formCfg,
  setFormCfg,
  loadAll,
  onToast,
}: Readonly<PortalPaymentsChannelsSectionProps>) {
  const formUid = useId();
  const [waEdits, setWaEdits] = useState<Record<string, string>>({});
  const [waApiTokenInput, setWaApiTokenInput] = useState("");
  const [waWebhookSecretInput, setWaWebhookSecretInput] = useState("");
  const [waVerifyTokenInput, setWaVerifyTokenInput] = useState("");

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


  return (
    <>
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
    </>
  );
}
