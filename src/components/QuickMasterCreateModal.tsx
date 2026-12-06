"use client";

import React, { useId, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { BookOpen, Plus, Store, UserPlus, X } from "lucide-react";
import type { UasUser } from "@/types/uas";
import { SelectWithOther } from "@/components/SelectWithOther";
import { CostCenterSelector } from "@/components/CostCenterSelector";
import { SaveDraftButton } from "@/components/SaveDraftButton";
import { PhoneContactInput } from "@/components/PhoneContactInput";

export type MasterCreateMode = "vendor" | "customer" | "coa";

export interface CreatedVendorResult {
  id: string;
  code: string;
  nameAr: string;
  nameEn?: string | null;
  phone: string;
  accountId: string;
}

export interface CreatedCustomerResult {
  id: string;
  code: string;
  name: string;
  nameAr: string;
  nameEn?: string | null;
  phone: string;
  address?: string | null;
  creditLimit?: number;
  accountId: string;
}

export interface CreatedCoaResult {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  level: number;
  type: string;
  isPosting: boolean;
}

interface CoaParentOption {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  level: number;
  type: string;
  isPosting: boolean;
  parentId?: string | null;
  lineageChain?: Array<{
    id: string;
    code: string;
    nameAr: string;
    nameEn: string;
    level: number;
  }>;
}

interface QuickMasterCreateModalProps {
  open: boolean;
  mode: MasterCreateMode;
  currentUser?: UasUser;
  defaultParentCode?: string;
  onClose: () => void;
  onCreatedVendor?: (vendor: CreatedVendorResult) => void;
  onCreatedCustomer?: (customer: CreatedCustomerResult) => void;
  onCreatedCoa?: (account: CreatedCoaResult) => void;
  onToast: (msg: string) => void;
}

function computeSuggestedChildCode(pid: string, parents: CoaParentOption[]): string {
  if (!pid || pid === "__GEN1_ROOT__") return "";
  const parent = parents.find((p) => p.id === pid);
  if (!parent) return "";
  const siblings = parents.filter((a) => a.parentId === parent.id);
  if (parent.level === 5) {
    if (siblings.length === 0) return `${parent.code}01`;
    let maxSuffix = 0;
    for (const s of siblings) {
      if (s.code.startsWith(parent.code)) {
        const suf = parseInt(s.code.slice(parent.code.length), 10);
        if (Number.isFinite(suf) && suf > maxSuffix) maxSuffix = suf;
      }
    }
    return `${parent.code}${String(maxSuffix + 1).padStart(2, "0")}`;
  }
  if (parent.level === 4) {
    if (siblings.length === 0) {
      if (parent.code.endsWith("00") && parent.code.length === 6) {
        return `${parent.code.slice(0, 4)}01`;
      }
      return `${parent.code}01`;
    }
    let maxVal = 0;
    for (const s of siblings) {
      const val = parseInt(s.code, 10);
      if (Number.isFinite(val) && val > maxVal) maxVal = val;
    }
    return String(maxVal + 1);
  }
  return `${parent.code}${siblings.length + 1}`;
}

export function QuickMasterCreateModal({
  open,
  mode,
  currentUser,
  defaultParentCode,
  onClose,
  onCreatedVendor,
  onCreatedCustomer,
  onCreatedCoa,
  onToast,
}: QuickMasterCreateModalProps) {
  const formUid = useId();
  const [submitting, setSubmitting] = useState(false);

  // Vendor / Customer shared fields
  const [nameAr, setNameAr] = useState("");
  const [nameEn, setNameEn] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [taxReg, setTaxReg] = useState("");
  const [address, setAddress] = useState("");
  const [creditLimit, setCreditLimit] = useState("500000");
  const [costCenterId, setCostCenterId] = useState("");

  // 6-Generation COA fields
  const [coaParents, setCoaParents] = useState<CoaParentOption[]>([]);
  const [parentId, setParentId] = useState("__GEN1_ROOT__");
  const [coaCode, setCoaCode] = useState("");
  const [rootType, setRootType] = useState("EXPENSE");

  useEffect(() => {
    if (!open || mode !== "coa") return;
    let active = true;
    fetch("/api/accounting/coa", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { flat?: CoaParentOption[] } | null) => {
        if (!active || !data?.flat) return;
        // Include summary nodes from level 1 up to level 5 (parents capable of holding children)
        const eligibleParents = data.flat.filter((a) => a.level < 6);
        setCoaParents(eligibleParents);
        const preferred =
          (defaultParentCode && eligibleParents.find((a) => a.code === defaultParentCode)) ||
          eligibleParents.find((a) => a.level === 4) ||
          eligibleParents[0];
        if (preferred) {
          setParentId(preferred.id);
          setCoaCode(computeSuggestedChildCode(preferred.id, eligibleParents));
        } else {
          setParentId("__GEN1_ROOT__");
          setCoaCode("");
        }
      })
      .catch(() => null);
    return () => {
      active = false;
    };
  }, [open, mode, defaultParentCode]);

  const resetAndClose = useCallback(() => {
    setNameAr("");
    setNameEn("");
    setPhone("");
    setEmail("");
    setTaxReg("");
    setAddress("");
    setCoaCode("");
    onClose();
  }, [onClose]);

  const mounted = useSyncExternalStore(
    () => () => { },
    () => true,
    () => false
  );

  // Trap Escape in capture phase to close ONLY this nested subform modal without triggering parent drawers
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        resetAndClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [open, resetAndClose]);

  function handleParentChange(newPid: string) {
    setParentId(newPid);
    setCoaCode(computeSuggestedChildCode(newPid, coaParents));
  }

  if (!open || !mounted) return null;

  const actor = currentUser
    ? {
      userId: currentUser.id,
      userDisplay: currentUser.name,
      userRole: currentUser.role,
    }
    : undefined;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!nameAr.trim()) {
      onToast("يرجى إدخال الاسم العربي");
      return;
    }

    setSubmitting(true);
    try {
      if (mode === "vendor") {
        const res = await fetch("/api/procurement/vendors", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            nameAr: nameAr.trim(),
            nameEn: nameEn.trim() || undefined,
            phone: phone.trim() || "777000000",
            email: email.trim() || undefined,
            taxRegistration: taxReg.trim() || undefined,
            address: address.trim() || undefined,
            costCenterId: costCenterId || undefined,
            actor,
          }),
        });
        const data = (await res.json()) as { error?: string; vendor?: CreatedVendorResult };
        if (!res.ok || !data.vendor) {
          onToast(data.error || "تعذر إنشاء ملف المورد");
          return;
        }
        onToast(`✅ تم إنشاء المورد (${data.vendor.nameAr}) وفتح حساب ذمم 2111xx`);
        onCreatedVendor?.(data.vendor);
        resetAndClose();
        return;
      }

      if (mode === "customer") {
        const res = await fetch("/api/sales/customers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            nameAr: nameAr.trim(),
            nameEn: nameEn.trim() || undefined,
            phone: phone.trim() || "777000000",
            address: address.trim() || undefined,
            creditLimit: Number(creditLimit) || 0,
            costCenterId: costCenterId || undefined,
            actor,
          }),
        });
        const data = (await res.json()) as { error?: string; customer?: CreatedCustomerResult };
        if (!res.ok || !data.customer) {
          onToast(data.error || "تعذر إنشاء ملف العميل");
          return;
        }
        onToast(`✅ تم إنشاء العميل (${data.customer.nameAr}) وفتح حساب ذمم 1131xx`);
        onCreatedCustomer?.(data.customer);
        resetAndClose();
        return;
      }

      const isRoot = parentId === "__GEN1_ROOT__" || !parentId;
      const res = await fetch("/api/accounting/coa", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          parentId: isRoot ? undefined : parentId,
          level: isRoot ? 1 : undefined,
          type: isRoot ? rootType : undefined,
          code: coaCode.trim() || undefined,
          nameAr: nameAr.trim(),
          nameEn: nameEn.trim() || nameAr.trim(),
          actor,
        }),
      });
      const data = (await res.json()) as { error?: string; account?: CreatedCoaResult };
      if (!res.ok || !data.account) {
        onToast(data.error || "تعذر إنشاء الحساب المحاسبي");
        return;
      }
      onToast(`✅ تم فتح الحساب الهرمي [${data.account.code}] ${data.account.nameAr} (الجيل ${data.account.level})`);
      onCreatedCoa?.(data.account);
      resetAndClose();
    } catch {
      onToast("تعذر الاتصال بالخادم");
    } finally {
      setSubmitting(false);
    }
  }

  const titleMap: Record<MasterCreateMode, string> = {
    vendor: "إضافة مورد / مالك مشروع جديد",
    customer: "إضافة عميل جديد (ذمم مدينة 1131xx)",
    coa: "إنشاء حساب تفصيلي من المستوى الخامس (Tier-5 COA)",
  };

  const subtitleMap: Record<MasterCreateMode, string> = {
    vendor: "إنشاء فوري مع فتح حساب أستاذ فرعي ضمن ذمم الموردين (2111xx)",
    customer: "إنشاء فوري مع ربط آلي بشجرة الحسابات وحد ائتماني",
    coa: "اختر الحساب الرقابي الأب (T4) ليتم فتح حساب ترحيل (T5 Posting) فوري",
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[70] bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4 no-print"
      onClick={(e) => {
        e.stopPropagation();
        resetAndClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={titleMap[mode]}
    >
      <div
        className="relative z-[80] card-surface rounded-3xl max-w-lg w-full p-6 shadow-2xl space-y-4 border border-slate-200 dark:border-slate-700"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-700 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl accent-bg flex items-center justify-center shrink-0">
              {mode === "vendor" ? (
                <Store className="w-5 h-5" />
              ) : mode === "customer" ? (
                <UserPlus className="w-5 h-5" />
              ) : (
                <BookOpen className="w-5 h-5" />
              )}
            </div>
            <div>
              <h3 className="text-sm font-extrabold">{titleMap[mode]}</h3>
              <p className="text-[11px] text-slate-500">{subtitleMap[mode]}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              resetAndClose();
            }}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3 text-xs">
          {mode === "coa" && (
            <div className="space-y-2.5">
              <div>
                <label htmlFor={`${formUid}-f1`} className="block font-bold mb-1">
                  الحساب الأب (المسار الهرمي من الجيل 1 إلى 5) *
                </label>
                <select id={`${formUid}-f1`} name="select_field_1"
                  value={parentId}
                  onChange={(e) => handleParentChange(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-medium"
                >
                  <option value="__GEN1_ROOT__">
                    -- إنشاء فئة رئيسية جديدة (الجيل 1 / Main Class Root) --
                  </option>
                  {coaParents.map((p) => {
                    const lineage =
                      p.lineageChain && p.lineageChain.length > 1
                        ? ` (${p.lineageChain.map((l) => l.nameAr).join(" > ")})`
                        : "";
                    return (
                      <option key={p.id} value={p.id}>
                        [الجيل {p.level}] {p.code} — {p.nameAr}{lineage}
                      </option>
                    );
                  })}
                </select>
              </div>

              {parentId === "__GEN1_ROOT__" && (
                <div>
                  <label htmlFor={`${formUid}-f2`} className="block font-bold mb-1">نوع الفئة المحاسبية *</label>
                  <SelectWithOther id={`${formUid}-f2`} name="selectwithother_field_2"
                    value={rootType}
                    onChange={setRootType}
                    options={[
                      { value: "ASSET", label: "أصول (ASSET)" },
                      { value: "LIABILITY", label: "خصوم / التزامات (LIABILITY)" },
                      { value: "EQUITY", label: "حقوق ملكية (EQUITY)" },
                      { value: "REVENUE", label: "إيرادات (REVENUE)" },
                      { value: "EXPENSE", label: "مصروفات وتكاليف (EXPENSE)" },
                    ]}
                    otherOptionLabel="فئة محاسبية مخصصة / Custom Category"
                    customPlaceholder="أدخل الفئة المحاسبية المخصصة..."
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-bold"
                  />
                </div>
              )}

              {/* Visual 6-Generation Lineage Cascade Banner */}
              {(() => {
                const selectedParent = coaParents.find((p) => p.id === parentId);
                const targetLevel = selectedParent ? selectedParent.level + 1 : 1;
                const isPostingLeaf = targetLevel >= 5;
                return (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/40 p-2.5 space-y-1.5 text-[11px]">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-500">
                        مسار النسب الشجري (Lineage Chain):
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${isPostingLeaf
                          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 border border-emerald-300"
                          : "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                          }`}
                      >
                        الهدف: الجيل {targetLevel} • {isPostingLeaf ? "حساب ترحيل (Posting Leaf)" : "حساب تجميعي (Summary Header)"}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1 text-[10px] text-slate-700 dark:text-slate-300">
                      {selectedParent?.lineageChain?.map((l) => (
                        <React.Fragment key={l.id}>
                          <span className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono">
                            G{l.level}: {l.code} • {l.nameAr}
                          </span>
                          <span className="text-slate-400">←</span>
                        </React.Fragment>
                      ))}
                      <span className="px-2 py-0.5 rounded bg-emerald-500 text-white font-extrabold font-mono shadow-sm">
                        G{targetLevel} الجديد: {coaCode.trim() || "آلي"} • {nameAr.trim() || "الحساب الجديد"}
                      </span>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor={`${formUid}-f3`} className="block font-bold mb-1">الاسم العربي *</label>
              <input id={`${formUid}-f3`} name="text_field_3"
                type="text"
                required
                value={nameAr}
                onChange={(e) => setNameAr(e.target.value)}
                placeholder={
                  mode === "vendor"
                    ? "مثال: مؤسسة الإمداد التجاري"
                    : mode === "customer"
                      ? "مثال: عميل تجاري جديد"
                      : "مثال: مصروف صيانة وتشغيل"
                }
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f4`} className="block font-bold mb-1">English Name</label>
              <input id={`${formUid}-f4`} name="text_field_4"
                type="text"
                value={nameEn}
                onChange={(e) => setNameEn(e.target.value)}
                placeholder="Optional English title"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
              />
            </div>
          </div>

          {mode === "coa" ? (
            <div>
              <label htmlFor={`${formUid}-f5`} className="block font-bold mb-1">الرمز المحاسبي (اختياري — يتولد آلياً)</label>
              <input id={`${formUid}-f5`} name="text_field_5"
                type="text"
                value={coaCode}
                onChange={(e) => setCoaCode(e.target.value)}
                placeholder="اتركه فارغاً للتوليد التسلسلي الآلي"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono"
              />
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor={`${formUid}-f6`} className="block font-bold mb-1">رقم الهاتف *</label>
                  <PhoneContactInput id={`${formUid}-f6`} name="phonecontactinput_field_6"
                    value={phone}
                    onChange={setPhone}
                    onContactSelected={(c) => {
                      if (!nameAr.trim() && c.name) setNameAr(c.name);
                    }}
                    placeholder="777000000"
                    inputClassName="flex-1 min-w-0 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono text-right"
                  />
                </div>
                {mode === "vendor" ? (
                  <div>
                    <label htmlFor={`${formUid}-f7`} className="block font-bold mb-1">الرقم الضريبي</label>
                    <input id={`${formUid}-f7`} name="text_field_7"
                      type="text"
                      value={taxReg}
                      onChange={(e) => setTaxReg(e.target.value)}
                      placeholder="اختياري"
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                    />
                  </div>
                ) : (
                  <div>
                    <label htmlFor={`${formUid}-f8`} className="block font-bold mb-1">الحد الائتماني (YER)</label>
                    <input id={`${formUid}-f8`} name="number_field_8"
                      type="number"
                      min={0}
                      value={creditLimit}
                      onChange={(e) => setCreditLimit(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 tabular-nums"
                    />
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor={`${formUid}-f9`} className="block font-bold mb-1">العنوان</label>
                  <input id={`${formUid}-f9`} name="text_field_9"
                    type="text"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="المدينة / المنطقة"
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                  />
                </div>
                {mode === "vendor" && (
                  <div>
                    <label htmlFor={`${formUid}-f10`} className="block font-bold mb-1">البريد الإلكتروني</label>
                    <input id={`${formUid}-f10`} name="email_field_10"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="vendor@example.com"
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                    />
                  </div>
                )}
              </div>
              <CostCenterSelector id={`${formUid}-f11`} name="costcenterselector_field_11" value={costCenterId} onChange={setCostCenterId} />
            </>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-700">
            {mode !== "coa" && (
              <SaveDraftButton
                module={mode === "vendor" ? "PROCUREMENT" : "SALES"}
                formType={mode === "vendor" ? "VENDOR" : "CUSTOMER"}
                getTitleAr={() => `مسودة ${mode === "vendor" ? "مورد" : "عميل"}: ${nameAr.trim() || "جديد"}`}
                getPayload={() => ({ nameAr, nameEn, phone, email, taxRegistration: taxReg, address, creditLimit: Number(creditLimit) || 0, costCenterId: costCenterId || null })}
                actor={actor}
                onToast={onToast}
              />
            )}
            <button
              type="button"
              onClick={resetAndClose}
              className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1.5 disabled:opacity-60"
            >
              <Plus className="w-4 h-4" />
              <span>{submitting ? "جاري الحفظ..." : "حفظ وإضافة"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}

