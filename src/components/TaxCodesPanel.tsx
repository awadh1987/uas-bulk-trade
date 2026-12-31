"use client";

import React, { useCallback, useEffect, useId, useState } from "react";
import { safeFetchJson } from "@/lib/apiClient";
import { useConfirmAction } from "@/components/ui/useConfirmAction";
import { CheckCircle2, ChevronDown, ChevronUp, Edit3, Percent, Plus, RefreshCw, ShieldAlert, Trash2 } from "lucide-react";

interface TaxRateRow {
  id: string;
  ratePct: number | string;
  effectiveFrom: string;
  effectiveTo?: string | null;
}

interface TaxCodeRow {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  taxType: string;
  ratePct: number | string;
  isInclusive: boolean;
  isCompound: boolean;
  salesTaxAccountCode: string;
  purchaseTaxAccountCode: string;
  whtAccountCode: string;
  isActive: boolean;
  rates: TaxRateRow[];
}

interface FlatAccountOption {
  id: string;
  code: string;
  nameAr: string;
  nameEn?: string | null;
  isPostable?: boolean;
}

interface TaxCodesPanelProps {
  lang?: "ar" | "en";
  readOnly?: boolean;
  onToast: (msg: string) => void;
}

export function TaxCodesPanel({ lang = "ar", readOnly = false, onToast }: TaxCodesPanelProps) {
  const formUid = useId();
  const { confirmAction, confirmDialog } = useConfirmAction(lang === "ar" ? "rtl" : "ltr");
  const isAr = lang === "ar";
  const [taxCodes, setTaxCodes] = useState<TaxCodeRow[]>([]);
  const [accounts, setAccounts] = useState<FlatAccountOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Form state (Create or Edit existing)
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [nameAr, setNameAr] = useState("");
  const [nameEn, setNameEn] = useState("");
  const [taxType, setTaxType] = useState("VAT");
  const [ratePct, setRatePct] = useState("15");
  const [effectiveFrom, setEffectiveFrom] = useState(() => new Date().toISOString().slice(0, 10));
  const [isInclusive, setIsInclusive] = useState(false);
  const [isCompound, setIsCompound] = useState(false);
  const [salesTaxAccountCode, setSalesTaxAccountCode] = useState("214101");
  const [purchaseTaxAccountCode, setPurchaseTaxAccountCode] = useState("114301");
  const [whtAccountCode, setWhtAccountCode] = useState("214201");
  const [isActive, setIsActive] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [taxRes, coaRes] = await Promise.all([
        safeFetchJson<{ taxCodes?: TaxCodeRow[] }>("/api/accounting/taxes"),
        safeFetchJson<{ flat?: FlatAccountOption[] }>("/api/accounting/coa"),
      ]);
      if (taxRes.ok && Array.isArray(taxRes.data?.taxCodes)) {
        setTaxCodes(taxRes.data.taxCodes);
      }
      if (coaRes.ok && Array.isArray(coaRes.data?.flat)) {
        setAccounts(coaRes.data.flat.filter((a: FlatAccountOption) => a.isPostable !== false));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadData();
    });
    return () => {
      active = false;
    };
  }, [loadData]);

  function resetForm() {
    setEditingCode(null);
    setCode("");
    setNameAr("");
    setNameEn("");
    setTaxType("VAT");
    setRatePct("15");
    setEffectiveFrom(new Date().toISOString().slice(0, 10));
    setIsInclusive(false);
    setIsCompound(false);
    setSalesTaxAccountCode("214101");
    setPurchaseTaxAccountCode("114301");
    setWhtAccountCode("214201");
    setIsActive(true);
  }

  function startEdit(tc: TaxCodeRow) {
    setEditingCode(tc.code);
    setCode(tc.code);
    setNameAr(tc.nameAr);
    setNameEn(tc.nameEn || tc.nameAr);
    setTaxType(tc.taxType || "VAT");
    setRatePct(String(Number(tc.ratePct) || 0));
    setEffectiveFrom(
      tc.rates?.[0]?.effectiveFrom
        ? String(tc.rates[0].effectiveFrom).slice(0, 10)
        : new Date().toISOString().slice(0, 10)
    );
    setIsInclusive(Boolean(tc.isInclusive));
    setIsCompound(Boolean(tc.isCompound));
    setSalesTaxAccountCode(tc.salesTaxAccountCode || "214101");
    setPurchaseTaxAccountCode(tc.purchaseTaxAccountCode || "114301");
    setWhtAccountCode(tc.whtAccountCode || "214201");
    setIsActive(Boolean(tc.isActive));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleanCode = code.trim().toUpperCase();
    if (!cleanCode || !nameAr.trim()) {
      onToast(isAr ? "يرجى إدخال رمز الضريبة والاسم بالعربية" : "Tax code and Arabic name are required");
      return;
    }
    setSaving(true);
    try {
      const res = await safeFetchJson<{ taxCode?: TaxCodeRow; error?: string }>("/api/accounting/taxes", {
        method: editingCode ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: cleanCode,
          nameAr: nameAr.trim(),
          nameEn: (nameEn || nameAr).trim(),
          taxType,
          ratePct: Number(ratePct),
          effectiveFrom,
          isInclusive,
          isCompound,
          salesTaxAccountCode,
          purchaseTaxAccountCode,
          whtAccountCode,
          isActive,
        }),
      });
      if (!res.ok || !res.data?.taxCode) {
        onToast(res.data?.error || (isAr ? "تعذر حفظ كود الضريبة" : "Failed to save tax code"));
        return;
      }
      onToast(
        editingCode
          ? isAr ? `تم تحديث كود الضريبة (${cleanCode})` : `Updated tax code (${cleanCode})`
          : isAr ? `تم إضافة كود الضريبة (${cleanCode})` : `Created tax code (${cleanCode})`
      );
      resetForm();
      await loadData();
    } finally {
      setSaving(false);
    }
  }

  async function handleDeactivate(tc: TaxCodeRow) {
    const confirmed = await confirmAction({
      title: isAr ? "تعطيل كود الضريبة" : "Deactivate Tax Code",
      description: isAr
        ? `هل أنت متأكد من تعطيل كود الضريبة (${tc.code})؟ لن يكون متاحاً للفواتير الجديدة.`
        : `Are you sure you want to deactivate tax code (${tc.code})?`,
      confirmLabel: isAr ? "تعطيل" : "Deactivate",
      cancelLabel: isAr ? "إلغاء" : "Cancel",
      tone: "warning",
    });
    if (!confirmed) return;
    setSaving(true);
    try {
      const res = await safeFetchJson<{ success?: boolean; error?: string }>(
        `/api/accounting/taxes?id=${encodeURIComponent(tc.id)}`,
        { method: "DELETE" }
      );
      if (!res.ok) {
        onToast(res.data?.error || (isAr ? "تعذر تعطيل كود الضريبة" : "Failed to deactivate tax code"));
        return;
      }
      onToast(isAr ? `تم تعطيل كود الضريبة (${tc.code})` : `Deactivated tax code (${tc.code})`);
      await loadData();
    } finally {
      setSaving(false);
    }
  }

  const taxAccountsList = accounts.length > 0 ? accounts : [];

  return (
    <div className="card-surface rounded-2xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <div className="flex items-center gap-2">
          <div className="w-9 h-9 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
            <Percent className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-black">
              {isAr ? "أكواد ونسب الضرائب (Tax Codes & Rates)" : "Tax Codes, Rates & GL Mapping"}
            </h3>
            <p className="text-[11px] text-slate-500">
              {isAr
                ? "إدارة ضريبة القيمة المضافة (VAT) وضريبة الاستقطاع (WHT) وسجل التواريخ الفعالة وربط حسابات الأستاذ العام"
                : "Configure VAT / WHT tax codes, effective date rate history, compound tax rules & GL accounts"}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadData()}
          disabled={loading}
          className="px-3 py-1.5 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>{isAr ? "تحديث" : "Refresh"}</span>
        </button>
      </div>

      {!readOnly && (
        <form onSubmit={handleSubmit} className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-black text-slate-700 dark:text-slate-200">
              {editingCode
                ? isAr ? `تعديل كود الضريبة: ${editingCode}` : `Edit Tax Code: ${editingCode}`
                : isAr ? "إضافة كود ضريبي جديد" : "Create New Tax Code"}
            </span>
            {editingCode && (
              <button
                type="button"
                onClick={resetForm}
                className="text-[11px] font-bold text-slate-500 hover:underline"
              >
                {isAr ? "إلغاء التعديل" : "Cancel Edit"}
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
            <div>
              <label htmlFor={`${formUid}-code`} className="block font-bold mb-1">
                {isAr ? "الرمز *" : "Code *"}
              </label>
              <input
                id={`${formUid}-code`}
                name="tax_code"
                type="text"
                required
                disabled={Boolean(editingCode)}
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="VAT15 / WHT5"
                className="w-full rounded-lg border px-2.5 py-2 font-mono font-bold uppercase disabled:opacity-60"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-nameAr`} className="block font-bold mb-1">
                {isAr ? "الاسم بالعربية *" : "Arabic Name *"}
              </label>
              <input
                id={`${formUid}-nameAr`}
                name="tax_name_ar"
                type="text"
                required
                value={nameAr}
                onChange={(e) => setNameAr(e.target.value)}
                placeholder={isAr ? "ضريبة القيمة المضافة 15%" : "Arabic label"}
                className="w-full rounded-lg border px-2.5 py-2"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-nameEn`} className="block font-bold mb-1">
                {isAr ? "الاسم بالإنجليزية" : "English Name"}
              </label>
              <input
                id={`${formUid}-nameEn`}
                name="tax_name_en"
                type="text"
                value={nameEn}
                onChange={(e) => setNameEn(e.target.value)}
                placeholder="VAT 15%"
                className="w-full rounded-lg border px-2.5 py-2"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-type`} className="block font-bold mb-1">
                {isAr ? "النوع" : "Tax Type"}
              </label>
              <select
                id={`${formUid}-type`}
                name="tax_type"
                value={taxType}
                onChange={(e) => setTaxType(e.target.value)}
                className="w-full rounded-lg border px-2.5 py-2 font-bold"
              >
                <option value="VAT">VAT (ضريبة القيمة المضافة)</option>
                <option value="WHT">WHT (ضريبة الاستقطاع)</option>
                <option value="SALES_TAX">SALES_TAX (ضريبة مبيعات)</option>
                <option value="EXCISE">EXCISE (ضريبة انتقائية)</option>
              </select>
            </div>
            <div>
              <label htmlFor={`${formUid}-rate`} className="block font-bold mb-1">
                {isAr ? "النسبة (%)" : "Rate (%)"}
              </label>
              <input
                id={`${formUid}-rate`}
                name="tax_rate"
                type="number"
                step="0.01"
                min="0"
                max="100"
                required
                value={ratePct}
                onChange={(e) => setRatePct(e.target.value)}
                className="w-full rounded-lg border px-2.5 py-2 font-mono font-bold"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-eff`} className="block font-bold mb-1">
                {isAr ? "سارية من تاريخ" : "Effective From"}
              </label>
              <input
                id={`${formUid}-eff`}
                name="tax_effective_from"
                type="date"
                value={effectiveFrom}
                onChange={(e) => setEffectiveFrom(e.target.value)}
                className="w-full rounded-lg border px-2.5 py-2 font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label htmlFor={`${formUid}-salesAcc`} className="block font-bold mb-1">
                {isAr ? "حساب ضريبة المخرجات (المبيعات)" : "Output Tax GL Account"}
              </label>
              {taxAccountsList.length > 0 ? (
                <select
                  id={`${formUid}-salesAcc`}
                  name="sales_tax_account"
                  value={salesTaxAccountCode}
                  onChange={(e) => setSalesTaxAccountCode(e.target.value)}
                  className="w-full rounded-lg border px-2.5 py-2 font-mono"
                >
                  {!taxAccountsList.some((a) => a.code === salesTaxAccountCode) && (
                    <option value={salesTaxAccountCode}>{salesTaxAccountCode}</option>
                  )}
                  {taxAccountsList.map((a) => (
                    <option key={a.id} value={a.code}>
                      {a.code} — {a.nameAr}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={`${formUid}-salesAcc`}
                  name="sales_tax_account"
                  type="text"
                  value={salesTaxAccountCode}
                  onChange={(e) => setSalesTaxAccountCode(e.target.value)}
                  className="w-full rounded-lg border px-2.5 py-2 font-mono"
                />
              )}
            </div>
            <div>
              <label htmlFor={`${formUid}-purchAcc`} className="block font-bold mb-1">
                {isAr ? "حساب ضريبة المدخلات (المشتريات)" : "Input Tax GL Account"}
              </label>
              {taxAccountsList.length > 0 ? (
                <select
                  id={`${formUid}-purchAcc`}
                  name="purchase_tax_account"
                  value={purchaseTaxAccountCode}
                  onChange={(e) => setPurchaseTaxAccountCode(e.target.value)}
                  className="w-full rounded-lg border px-2.5 py-2 font-mono"
                >
                  {!taxAccountsList.some((a) => a.code === purchaseTaxAccountCode) && (
                    <option value={purchaseTaxAccountCode}>{purchaseTaxAccountCode}</option>
                  )}
                  {taxAccountsList.map((a) => (
                    <option key={a.id} value={a.code}>
                      {a.code} — {a.nameAr}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={`${formUid}-purchAcc`}
                  name="purchase_tax_account"
                  type="text"
                  value={purchaseTaxAccountCode}
                  onChange={(e) => setPurchaseTaxAccountCode(e.target.value)}
                  className="w-full rounded-lg border px-2.5 py-2 font-mono"
                />
              )}
            </div>
            <div>
              <label htmlFor={`${formUid}-whtAcc`} className="block font-bold mb-1">
                {isAr ? "حساب ضريبة الاستقطاع (WHT)" : "WHT GL Account"}
              </label>
              {taxAccountsList.length > 0 ? (
                <select
                  id={`${formUid}-whtAcc`}
                  name="wht_account"
                  value={whtAccountCode}
                  onChange={(e) => setWhtAccountCode(e.target.value)}
                  className="w-full rounded-lg border px-2.5 py-2 font-mono"
                >
                  {!taxAccountsList.some((a) => a.code === whtAccountCode) && (
                    <option value={whtAccountCode}>{whtAccountCode}</option>
                  )}
                  {taxAccountsList.map((a) => (
                    <option key={a.id} value={a.code}>
                      {a.code} — {a.nameAr}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={`${formUid}-whtAcc`}
                  name="wht_account"
                  type="text"
                  value={whtAccountCode}
                  onChange={(e) => setWhtAccountCode(e.target.value)}
                  className="w-full rounded-lg border px-2.5 py-2 font-mono"
                />
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-4">
              <label className="inline-flex items-center gap-1.5 font-bold cursor-pointer">
                <input id={`${formUid}-inc`} name="is_inclusive" type="checkbox" checked={isInclusive} onChange={(e) => setIsInclusive(e.target.checked)} />
                <span>{isAr ? "شامل الضريبة (Inclusive)" : "Tax Inclusive"}</span>
              </label>
              <label className="inline-flex items-center gap-1.5 font-bold cursor-pointer">
                <input id={`${formUid}-comp`} name="is_compound" type="checkbox" checked={isCompound} onChange={(e) => setIsCompound(e.target.checked)} />
                <span>{isAr ? "ضريبة مركبة على صافي+ضريبة (Compound)" : "Compound Tax"}</span>
              </label>
              <label className="inline-flex items-center gap-1.5 font-bold cursor-pointer">
                <input id={`${formUid}-act`} name="is_active" type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
                <span>{isAr ? "مفعل (Active)" : "Active"}</span>
              </label>
            </div>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-xl accent-bg font-black inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              {editingCode ? <CheckCircle2 className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              <span>
                {saving
                  ? isAr ? "جاري الحفظ..." : "Saving..."
                  : editingCode
                  ? isAr ? "حفظ التعديلات" : "Update Tax Code"
                  : isAr ? "إضافة كود الضريبة" : "Create Tax Code"}
              </span>
            </button>
          </div>
        </form>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-xs text-right border-collapse">
          <thead>
            <tr className="bg-slate-100 dark:bg-slate-800 border-b">
              <th className="p-2">{isAr ? "الرمز" : "Code"}</th>
              <th className="p-2">{isAr ? "الاسم" : "Name"}</th>
              <th className="p-2">{isAr ? "النوع" : "Type"}</th>
              <th className="p-2">{isAr ? "النسبة" : "Rate"}</th>
              <th className="p-2">{isAr ? "حسابات الأستاذ (مخرجات / مدخلات / WHT)" : "GL Accounts"}</th>
              <th className="p-2">{isAr ? "الخصائص" : "Flags"}</th>
              <th className="p-2">{isAr ? "الحالة" : "Status"}</th>
              <th className="p-2">{isAr ? "إجراءات" : "Actions"}</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {taxCodes.map((tc) => (
              <React.Fragment key={tc.id}>
                <tr>
                  <td className="p-2 font-mono font-black">{tc.code}</td>
                  <td className="p-2 font-bold">
                    <div>{tc.nameAr}</div>
                    {tc.nameEn && tc.nameEn !== tc.nameAr && (
                      <div className="text-[10px] text-slate-400">{tc.nameEn}</div>
                    )}
                  </td>
                  <td className="p-2 font-mono">{tc.taxType}</td>
                  <td className="p-2 font-mono font-black">{Number(tc.ratePct).toFixed(2)}%</td>
                  <td className="p-2 font-mono text-[11px]">
                    {tc.salesTaxAccountCode} / {tc.purchaseTaxAccountCode} / {tc.whtAccountCode}
                  </td>
                  <td className="p-2 text-[11px]">
                    {tc.isInclusive ? (isAr ? "شامل" : "Incl.") : (isAr ? "إضافي" : "Excl.")}
                    {tc.isCompound ? (isAr ? " • مركب" : " • Compound") : ""}
                  </td>
                  <td className="p-2">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        tc.isActive
                          ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
                          : "bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400"
                      }`}
                    >
                      {tc.isActive ? (isAr ? "نشط" : "Active") : (isAr ? "معطل" : "Inactive")}
                    </span>
                  </td>
                  <td className="p-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setExpandedId(expandedId === tc.id ? null : tc.id)}
                        className="p-1.5 rounded-lg border hover:bg-slate-50 dark:hover:bg-slate-800"
                        title={isAr ? "سجل النسب" : "Rate history"}
                      >
                        {expandedId === tc.id ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                      </button>
                      {!readOnly && (
                        <>
                          <button
                            type="button"
                            onClick={() => startEdit(tc)}
                            className="p-1.5 rounded-lg border hover:bg-slate-50 dark:hover:bg-slate-800 text-indigo-600"
                            title={isAr ? "تعديل" : "Edit"}
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          {tc.isActive && (
                            <button
                              type="button"
                              onClick={() => void handleDeactivate(tc)}
                              className="p-1.5 rounded-lg border hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600"
                              title={isAr ? "تعطيل" : "Deactivate"}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </td>
                </tr>
                {expandedId === tc.id && (
                  <tr className="bg-slate-50/70 dark:bg-slate-900/40">
                    <td colSpan={8} className="p-3">
                      <div className="font-bold mb-1.5 text-[11px] flex items-center gap-1.5">
                        <ShieldAlert className="w-3.5 h-3.5 text-amber-500" />
                        <span>{isAr ? `سجل النسب التاريخية لكود (${tc.code}):` : `Historical Tax Rates (${tc.code}):`}</span>
                      </div>
                      {tc.rates && tc.rates.length > 0 ? (
                        <div className="flex flex-wrap gap-2">
                          {tc.rates.map((r) => (
                            <div key={r.id} className="px-2.5 py-1 rounded-lg border bg-white dark:bg-slate-900 font-mono text-[11px]">
                              <span className="font-black">{Number(r.ratePct).toFixed(2)}%</span>
                              {" — "}
                              <span>{String(r.effectiveFrom).slice(0, 10)}</span>
                              {" → "}
                              <span>{r.effectiveTo ? String(r.effectiveTo).slice(0, 10) : isAr ? "حالي" : "Current"}</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-[11px] text-slate-400">{isAr ? "لا يوجد سجل تغييرات تاريخي." : "No rate history."}</div>
                      )}
                    </td>
                  </tr>
                )}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {confirmDialog}
    </div>
  );
}
