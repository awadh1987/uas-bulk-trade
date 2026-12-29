"use client";

import React, { useId, useMemo, useState } from "react";
import {
  Banknote,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Landmark,
  QrCode,
  Send,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { formatIsoToDmyTime, formatMoney } from "@/lib/uiFormatters";
import type {
  ClientPaymentDeclarationView,
  PublicPaymentChannelType,
  TenantPublicPaymentMethod,
} from "@/lib/payments/tenantPaymentMethodProjection";

interface OpenBillSimpleOption {
  id: string;
  invoiceNumber: string;
  balanceDue: number;
  currency: string;
}

interface ClientPortalPaymentMethodsCardProps {
  paymentMethods: TenantPublicPaymentMethod[];
  creditEligible: boolean;
  declarations: ClientPaymentDeclarationView[];
  openBills: OpenBillSimpleOption[];
  apiUrl: (path: string) => string;
  resolveHeaders: (extra?: Record<string, string>) => Record<string, string>;
  onSubmitted: () => Promise<void> | void;
  onToast: (msg: string) => void;
}

function channelIcon(chType: PublicPaymentChannelType) {
  switch (chType) {
    case "CASH":
      return <Banknote className="w-4 h-4 text-emerald-600" />;
    case "BANK_TRANSFER":
      return <Landmark className="w-4 h-4 text-indigo-600" />;
    case "WALLET":
      return <Wallet className="w-4 h-4 text-teal-600" />;
    case "QR":
      return <QrCode className="w-4 h-4 text-violet-600" />;
    case "CREDIT_ELIGIBLE":
      return <ShieldCheck className="w-4 h-4 text-amber-600" />;
  }
}

export function ClientPortalPaymentMethodsCard({
  paymentMethods,
  creditEligible,
  declarations,
  openBills,
  apiUrl,
  resolveHeaders,
  onSubmitted,
  onToast,
}: ClientPortalPaymentMethodsCardProps) {
  const uid = useId();
  const [selectedMethodId, setSelectedMethodId] = useState<string>(
    () => paymentMethods[0]?.id || ""
  );
  const [invoiceId, setInvoiceId] = useState<string>("");
  const [transferReference, setTransferReference] = useState<string>("");
  const [amountInput, setAmountInput] = useState<string>("");
  const [noteInput, setNoteInput] = useState<string>("");
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const effectiveSelectedId = useMemo(() => {
    if (selectedMethodId && paymentMethods.some((m) => m.id === selectedMethodId)) {
      return selectedMethodId;
    }
    return paymentMethods[0]?.id || "";
  }, [selectedMethodId, paymentMethods]);

  const selectedMethod = useMemo(
    () => paymentMethods.find((m) => m.id === effectiveSelectedId) || null,
    [paymentMethods, effectiveSelectedId]
  );

  async function handleCopyText(val: string, label: string) {
    try {
      await navigator.clipboard?.writeText(val);
      onToast(`✅ تم نسخ ${label}: ${val}`);
    } catch {
      onToast(val);
    }
  }

  async function handleSubmitDeclaration(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedMethod || submitting) return;
    setErrMsg(null);

    if (selectedMethod.requiresReference && transferReference.trim().length < 3) {
      setErrMsg("يرجى إدخال رقم الحوالة / المرجع (3 أحرف أو أرقام على الأقل).");
      return;
    }

    setSubmitting(true);
    try {
      const normRef = transferReference.trim().replace(/[\s\-_/]+/g, "").toUpperCase();
      const idemKey = `portal-pdec-${selectedMethod.id}-${invoiceId || "acct"}-${normRef || Date.now()}`;
      const res = await fetch(apiUrl("/api/client-portal/statement"), {
        method: "POST",
        credentials: "include",
        headers: resolveHeaders({
          "Content-Type": "application/json",
          "X-Idempotency-Key": idemKey,
        }),
        body: JSON.stringify({
          action: "SUBMIT_PAYMENT_DECLARATION",
          paymentMethodId: selectedMethod.id,
          transferReference: transferReference.trim(),
          amount: amountInput.trim() ? Number(amountInput) : null,
          currency: selectedMethod.currencies[0] || "YER",
          invoiceId: invoiceId || null,
          note: noteInput.trim(),
          idempotencyKey: idemKey,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        message?: string;
        declaration?: ClientPaymentDeclarationView;
      };
      if (!res.ok) {
        setErrMsg(data.error || "تعذر إرسال إشعار تفضيل / مرجع السداد");
        return;
      }
      setTransferReference("");
      setAmountInput("");
      setNoteInput("");
      setInvoiceId("");
      onToast(
        data.message ||
        "✅ تم إرسال إشعار السداد للمراجعة — لن يتم تعديل الرصيد إلا بعد اعتماد المحاسب"
      );
      await onSubmitted();
    } catch {
      setErrMsg("تعذر الاتصال بالخادم أثناء إرسال التصريح");
    } finally {
      setSubmitting(false);
    }
  }

  if (paymentMethods.length === 0 && declarations.length === 0) {
    return null;
  }

  return (
    <div
      data-testid="client-portal-payment-methods-section"
      className="card-surface rounded-2xl p-5 space-y-4 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-black text-sm flex items-center gap-2">
            <CreditCard className="w-4 h-4 text-emerald-600" />
            <span>وسائل السداد المعتمدة وإرسال مرجع / تفضيل الدفع</span>
          </h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            انسخ بيانات التحويل أو المحفظة أدناه ثم أرسل رقم المرجع أو تفضيل السداد للمراجعة (يُعتمد القيد وسند القبض بواسطة الموظف المختص فقط).
          </p>
        </div>
        <span
          data-testid="client-portal-credit-eligibility-badge"
          className={`px-2.5 py-1 rounded-full text-[11px] font-extrabold ${creditEligible
              ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
              : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
            }`}
        >
          {creditEligible
            ? "الآجل: مؤهل (حد ائتماني نشط)"
            : "الآجل: غير مفعّل لحسابك حالياً"}
        </span>
      </div>

      {/* Portal-Enabled Payment Methods Grid */}
      {paymentMethods.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {paymentMethods.map((m) => {
            const isSelected = m.id === effectiveSelectedId;
            const copyTarget = m.accountOrWalletNumber || m.instructions || "";
            return (
              <div
                key={m.id}
                data-testid={`portal-pm-card-${m.id}`}
                onClick={() => setSelectedMethodId(m.id)}
                className={`p-3 rounded-xl border cursor-pointer transition space-y-1.5 ${isSelected
                    ? "border-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/25 ring-1 ring-emerald-400/50"
                    : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-600"
                  }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-black text-xs">
                    {channelIcon(m.channelType)}
                    <span>{m.labelAr}</span>
                  </div>
                  <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 font-mono text-[10px] font-bold">
                    {m.currencies.join(" / ")}
                  </span>
                </div>

                {m.accountOrWalletNumber && (
                  <div className="flex items-center justify-between gap-2 bg-slate-50 dark:bg-slate-800/70 rounded-lg px-2 py-1">
                    <span className="font-mono font-black text-emerald-700 dark:text-emerald-300">
                      <bdi dir="ltr">{m.accountOrWalletNumber}</bdi>
                    </span>
                    <button
                      type="button"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        void handleCopyText(m.accountOrWalletNumber!, "رقم الحساب/المحفظة");
                      }}
                      className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-500"
                      title="نسخ رقم الحساب / المحفظة"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {m.beneficiaryName && (
                  <div className="text-[11px] text-slate-600 dark:text-slate-300">
                    المستفيد: <strong>{m.beneficiaryName}</strong>
                  </div>
                )}

                {m.instructions && (
                  <div className="flex items-start justify-between gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 bg-slate-50/80 dark:bg-slate-800/40 rounded-lg p-2">
                    <span className="leading-relaxed">{m.instructions}</span>
                    {!m.accountOrWalletNumber && copyTarget && (
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          void handleCopyText(copyTarget, "تعليمات السداد");
                        }}
                        className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-500 shrink-0"
                        title="نسخ التعليمات"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}

                {m.qrImageUrl && (
                  <div className="pt-1">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={m.qrImageUrl}
                      alt={`QR ${m.labelAr}`}
                      className="w-24 h-24 rounded-lg border border-slate-200 dark:border-slate-700 object-contain bg-white p-1"
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Declaration-Only Payment Preference / Reference Submission Form */}
      {selectedMethod && (
        <form
          onSubmit={handleSubmitDeclaration}
          data-testid="client-portal-payment-declaration-form"
          className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/60 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-black text-xs">
              إرسال إشعار تفضيل / مرجع سداد عبر: {selectedMethod.labelAr}
            </span>
            <span className="text-[10px] font-bold text-amber-700 dark:text-amber-300">
              حالة مبدئية: بانتظار اعتماد الموظف (PENDING_STAFF_APPROVAL)
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            <div>
              <label htmlFor={`${uid}-ref`} className="block font-bold mb-1">
                رقم المرجع / الحوالة {selectedMethod.requiresReference ? "*" : "(اختياري)"}
              </label>
              <input name="fld_clientportalpaymentmethodscard_1"
                id={`${uid}-ref`}
                type="text"
                dir="ltr"
                required={selectedMethod.requiresReference}
                data-testid="portal-decl-ref-input"
                value={transferReference}
                onChange={(e) => setTransferReference(e.target.value)}
                placeholder="مثال: REF-998877"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-right font-mono font-bold"
              />
            </div>

            <div>
              <label htmlFor={`${uid}-amt`} className="block font-bold mb-1">
                المبلغ التقديري ({selectedMethod.currencies[0] || "YER"})
              </label>
              <input name="fld_clientportalpaymentmethodscard_2"
                id={`${uid}-amt`}
                type="number"
                step="any"
                min="0"
                data-testid="portal-decl-amount-input"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                placeholder="اختياري"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 font-mono font-bold"
              />
            </div>

            <div>
              <label htmlFor={`${uid}-inv`} className="block font-bold mb-1">
                ربط بفاتورة مفتوحة (اختياري)
              </label>
              <select name="fld_clientportalpaymentmethodscard_3"
                id={`${uid}-inv`}
                value={invoiceId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setInvoiceId(nextId);
                  const found = openBills.find((b) => b.id === nextId);
                  if (found && !amountInput.trim()) {
                    setAmountInput(String(found.balanceDue));
                  }
                }}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 font-bold"
              >
                <option value="">دفعة عامة على الحساب</option>
                {openBills.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.invoiceNumber} — متبقي {formatMoney(b.balanceDue, b.currency)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor={`${uid}-note`} className="block font-bold mb-1">
                ملاحظة للمحاسب (اختياري)
              </label>
              <input name="fld_clientportalpaymentmethodscard_4"
                id={`${uid}-note`}
                type="text"
                data-testid="portal-decl-note-input"
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                placeholder="مثال: تم التحويل من حساب..."
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5"
              />
            </div>
          </div>

          {errMsg && (
            <div className="p-2 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-200 font-bold text-[11px]">
              {errMsg}
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              data-testid="portal-decl-submit-btn"
              className="px-4 py-2 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{submitting ? "جاري الإرسال..." : "إرسال تصريح السداد للمراجعة"}</span>
            </button>
          </div>
        </form>
      )}

      {/* Submitted Payment Declarations History */}
      {declarations.length > 0 && (
        <div className="space-y-2 pt-1">
          <div className="font-black text-xs text-slate-600 dark:text-slate-300">
            سجل تصاريح وتفضيلات السداد المرسلة ({declarations.length})
          </div>
          <div className="space-y-1.5">
            {declarations.slice(0, 10).map((d) => (
              <div
                key={d.id}
                data-testid={`portal-decl-row-${d.declarationNumber}`}
                className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2 text-[11px]"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-black px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                    <bdi dir="ltr">{d.declarationNumber}</bdi>
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full font-extrabold text-[10px] inline-flex items-center gap-1 ${d.status === "APPROVED"
                        ? "bg-emerald-100 text-emerald-700"
                        : d.status === "REJECTED"
                          ? "bg-rose-100 text-rose-700"
                          : "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-200"
                      }`}
                  >
                    {d.status === "APPROVED" ? (
                      <CheckCircle2 className="w-3 h-3" />
                    ) : (
                      <Clock className="w-3 h-3" />
                    )}
                    {d.statusLabelAr}
                  </span>
                  <span className="font-bold">{d.paymentMethodLabelAr}</span>
                  {d.transferReference && (
                    <span className="font-mono text-slate-600 dark:text-slate-300">
                      المرجع: <bdi dir="ltr">{d.transferReference}</bdi>
                    </span>
                  )}
                  {d.invoiceNumber && (
                    <span className="font-mono text-indigo-600 dark:text-indigo-300">
                      فاتورة: <bdi dir="ltr">{d.invoiceNumber}</bdi>
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 text-slate-500">
                  {d.amount !== null && (
                    <span className="font-mono font-black text-emerald-700 dark:text-emerald-300">
                      {formatMoney(d.amount, d.currency)}
                    </span>
                  )}
                  <span className="font-mono">
                    <bdi dir="ltr">{formatIsoToDmyTime(d.createdAt)}</bdi>
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
