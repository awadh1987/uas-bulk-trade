"use client";

import React, { useCallback, useEffect, useId, useState } from "react";
import { CheckCircle2, Copy, CreditCard, Download, Landmark, Loader2, Wallet } from "lucide-react";
import { getApiBaseUrl } from "@/lib/apiClient";

type PlanId = "starter" | "pro" | "enterprise";
type MethodId = "CARD_GATEWAY" | "BANK_TRANSFER" | "WALLET_TRANSFER";
type CurrencyCode = "YER" | "USD" | "SAR";
const CURRENCIES: CurrencyCode[] = ["YER", "USD", "SAR"];
const CURRENCY_LABEL: Record<CurrencyCode, { ar: string; en: string }> = {
  YER: { ar: "ريال يمني", en: "Yemeni rial" },
  USD: { ar: "دولار أمريكي", en: "US dollar" },
  SAR: { ar: "ريال سعودي", en: "Saudi riyal" },
};

function formatMoney(amount: number, currency: CurrencyCode): string {
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: currency === "YER" ? 0 : 2,
    maximumFractionDigits: currency === "YER" ? 0 : 2,
  }).format(amount);
}

interface PlanInfo {
  id: PlanId;
  nameAr: string;
  nameEn: string;
  prices: Record<CurrencyCode, number>;
  users: number;
  branches: number;
}
interface MethodInfo {
  id: MethodId;
  kind: "gateway" | "manual";
  labelAr: string;
  labelEn: string;
  available: boolean;
  currencies: CurrencyCode[];
  accounts?: { label: string; details: string }[];
}
interface OrderView {
  id: string;
  status: string;
  amount: number;
  currency: string;
  slug: string;
  checkoutUrl?: string;
  receiptNo?: string;
  licenseId?: string;
  proofSubmitted?: boolean;
}

const ORDER_STORAGE_KEY = "trading-ye:subscription-order";

function newIdempotencyKey(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return `sub_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

const METHOD_ICON: Record<MethodId, React.ReactNode> = {
  CARD_GATEWAY: <CreditCard className="w-4 h-4" aria-hidden="true" />,
  BANK_TRANSFER: <Landmark className="w-4 h-4" aria-hidden="true" />,
  WALLET_TRANSFER: <Wallet className="w-4 h-4" aria-hidden="true" />,
};

export function SubscriptionSignup({ isAr }: { isAr: boolean }) {
  const uid = useId();
  const [plans, setPlans] = useState<PlanInfo[]>([]);
  const [methods, setMethods] = useState<MethodInfo[]>([]);
  const [plan, setPlan] = useState<PlanId>("starter");
  const [method, setMethod] = useState<MethodId>("BANK_TRANSFER");
  const [currency, setCurrency] = useState<CurrencyCode>("USD");
  const [companyName, setCompanyName] = useState("");
  const [preferredSlug, setPreferredSlug] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [order, setOrder] = useState<OrderView | null>(null);
  const [token, setToken] = useState("");
  const [instructions, setInstructions] = useState("");
  const [idemKey] = useState(() => newIdempotencyKey());
  const [proofRef, setProofRef] = useState("");
  const [proofPayer, setProofPayer] = useState("");
  const [uaskey, setUaskey] = useState("");
  const [copied, setCopied] = useState(false);

  const api = useCallback((p: string) => `${getApiBaseUrl()}${p}`, []);

  useEffect(() => {
    fetch(api("/api/public/subscriptions"), { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { plans?: PlanInfo[]; methods?: MethodInfo[] }) => {
        setPlans(d.plans || []);
        setMethods(d.methods || []);
        const first = (d.methods || []).find((m) => m.available);
        if (first) setMethod(first.id);
      })
      .catch(() => setError(isAr ? "تعذر تحميل الباقات" : "Unable to load plans"));
    try {
      const saved = JSON.parse(sessionStorage.getItem(ORDER_STORAGE_KEY) || "null") as {
        id: string;
        token: string;
      } | null;
      if (saved?.id && saved?.token) {
        void refresh(saved.id, saved.token);
      }
    } catch {
      // ignore
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function refresh(id: string, tk: string) {
    const res = await fetch(api(`/api/public/subscriptions/${id}?token=${tk}`), { cache: "no-store" });
    const data = (await res.json()) as { order?: OrderView };
    if (data.order) {
      setToken(tk);
      setOrder(data.order);
      if (data.order.status === "LICENSE_ISSUED") {
        const del = await fetch(api(`/api/public/subscriptions/${id}/delivery?token=${tk}&type=key`), {
          cache: "no-store",
        });
        const dj = (await del.json()) as { uaskey?: string };
        if (dj.uaskey) setUaskey(dj.uaskey);
      }
    }
  }

  async function submitOrder(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(api("/api/public/subscriptions"), {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": idemKey },
        body: JSON.stringify({
          plan,
          method,
          currency,
          companyName,
          nameEn: companyName,
          preferredSlug,
          contactEmail,
          contactPhone,
        }),
      });
      const data = (await res.json()) as {
        success?: boolean;
        error?: string;
        order?: OrderView;
        accessToken?: string;
        instructionsAr?: string;
        instructionsEn?: string;
      };
      if (!res.ok || !data.order || !data.accessToken) {
        setError(data.error || (isAr ? "تعذر إنشاء الطلب" : "Could not create the order"));
        return;
      }
      setOrder(data.order);
      setToken(data.accessToken);
      setInstructions((isAr ? data.instructionsAr : data.instructionsEn) || "");
      sessionStorage.setItem(
        ORDER_STORAGE_KEY,
        JSON.stringify({ id: data.order.id, token: data.accessToken })
      );
      if (data.order.checkoutUrl) window.location.assign(data.order.checkoutUrl);
    } catch {
      setError(isAr ? "تعذر الاتصال بالخادم" : "Network error");
    } finally {
      setBusy(false);
    }
  }

  async function submitProof(e: React.FormEvent) {
    e.preventDefault();
    if (!order) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(api(`/api/public/subscriptions/${order.id}/proof`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, reference: proofRef, payerName: proofPayer }),
      });
      const data = (await res.json()) as { order?: OrderView; error?: string };
      if (!res.ok || !data.order) {
        setError(data.error || (isAr ? "تعذر إرسال الإثبات" : "Could not submit proof"));
        return;
      }
      setOrder(data.order);
    } finally {
      setBusy(false);
    }
  }

  async function copyKey() {
    try {
      await navigator.clipboard.writeText(uaskey);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError(isAr ? "تعذر النسخ" : "Copy failed");
    }
  }

  const selectedMethod = methods.find((m) => m.id === method);
  const inputCls =
    "w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2.5 text-sm min-h-11";
  const labelCls = "block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1";

  return (
    <section
      id="subscribe"
      data-testid="landing-subscription-section"
      dir={isAr ? "rtl" : "ltr"}
      aria-labelledby={`${uid}-title`}
      className="max-w-7xl mx-auto px-4 sm:px-8 py-10 space-y-6"
    >
      <div className="space-y-1">
        <h2 id={`${uid}-title`} className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white">
          {isAr ? "اشترك وفعّل منشأتك التجارية فوراً" : "Subscribe & activate your trading workspace"}
        </h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {isAr
            ? "اختر الباقة وطريقة الدفع، وسيصدر ترخيص UAS موقّع تلقائياً بعد تأكيد الدفع."
            : "Pick a plan and payment method. A signed UAS license is issued automatically once payment is confirmed."}
        </p>
      </div>

      {!order && (
        <form onSubmit={submitOrder} className="card-surface rounded-3xl p-5 sm:p-7 grid grid-cols-1 lg:grid-cols-2 gap-5 border border-slate-200 dark:border-slate-800">
          <div className="lg:col-span-2 max-w-xs">
            <label htmlFor={`${uid}-currency`} className={labelCls}>
              {isAr ? "عملة الدفع" : "Payment currency"}
            </label>
            <select
              id={`${uid}-currency`}
              name="currency"
              className={inputCls}
              value={currency}
              onChange={(e) => {
                const next = e.target.value as CurrencyCode;
                setCurrency(next);
                const cur = methods.find((m) => m.id === method);
                if (cur && !cur.currencies.includes(next)) {
                  const alt = methods.find((m) => m.available && m.currencies.includes(next));
                  if (alt) setMethod(alt.id);
                }
              }}
            >
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c} — {isAr ? CURRENCY_LABEL[c].ar : CURRENCY_LABEL[c].en}
                </option>
              ))}
            </select>
          </div>

          <fieldset className="space-y-2 lg:col-span-2">
            <legend className={labelCls}>{isAr ? "الباقة" : "Plan"}</legend>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {plans.map((p) => (
                <label
                  key={p.id}
                  htmlFor={`${uid}-plan-${p.id}`}
                  className={`cursor-pointer rounded-2xl border p-4 text-sm min-h-11 ${plan === p.id ? "border-emerald-600 bg-emerald-50 dark:bg-emerald-950/30" : "border-slate-200 dark:border-slate-700"}`}
                >
                  <input
                    id={`${uid}-plan-${p.id}`}
                    type="radio"
                    name={`${uid}-plan`}
                    className="sr-only"
                    checked={plan === p.id}
                    onChange={() => setPlan(p.id)}
                  />
                  <div className="font-black">{isAr ? p.nameAr : p.nameEn}</div>
                  <div className="text-emerald-700 dark:text-emerald-400 font-black">
                    <bdi dir="ltr">{formatMoney(p.prices[currency], currency)} {currency}</bdi> / {isAr ? "سنة" : "year"}
                  </div>
                  <div className="text-xs text-slate-500">
                    {isAr ? `${p.users} مستخدمين • ${p.branches} فروع` : `${p.users} users • ${p.branches} branches`}
                  </div>
                </label>
              ))}
            </div>
          </fieldset>

          <div>
            <label htmlFor={`${uid}-company`} className={labelCls}>
              {isAr ? "اسم المنشأة التجارية" : "Company name"}
            </label>
            <input id={`${uid}-company`} name="companyName" className={inputCls} required minLength={2} maxLength={150} value={companyName} onChange={(e) => setCompanyName(e.target.value)} autoComplete="organization" />
          </div>
          <div>
            <label htmlFor={`${uid}-slug`} className={labelCls}>
              {isAr ? "عنوان مساحة العمل (اختياري)" : "Workspace address (optional)"}
            </label>
            <input id={`${uid}-slug`} name="preferredSlug" dir="ltr" className={inputCls} pattern="[a-z0-9-]{3,32}" maxLength={32} value={preferredSlug} onChange={(e) => setPreferredSlug(e.target.value.toLowerCase())} placeholder="my-company" aria-describedby={`${uid}-slug-hint`} />
            <p id={`${uid}-slug-hint`} className="text-[11px] text-slate-400 mt-1" dir="ltr">
              {preferredSlug || "my-company"}.trading-ye.online
            </p>
          </div>
          <div>
            <label htmlFor={`${uid}-email`} className={labelCls}>
              {isAr ? "البريد الإلكتروني (مدير النظام)" : "Admin email"}
            </label>
            <input id={`${uid}-email`} name="adminEmail" dir="ltr" type="email" className={inputCls} required value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} autoComplete="email" />
          </div>
          <div>
            <label htmlFor={`${uid}-phone`} className={labelCls}>
              {isAr ? "رقم الهاتف / واتساب" : "Phone / WhatsApp"}
            </label>
            <input id={`${uid}-phone`} name="contactPhone" dir="ltr" type="tel" className={inputCls} value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} autoComplete="tel" />
          </div>

          <fieldset className="space-y-2 lg:col-span-2">
            <legend className={labelCls}>{isAr ? "طريقة الدفع" : "Payment method"}</legend>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {methods.map((m) => (
                <label
                  key={m.id}
                  htmlFor={`${uid}-method-${m.id}`}
                  className={`flex items-center gap-2 rounded-2xl border p-3 text-sm min-h-11 ${m.available && m.currencies.includes(currency) ? "cursor-pointer" : "opacity-50 cursor-not-allowed"} ${method === m.id ? "border-emerald-600 bg-emerald-50 dark:bg-emerald-950/30" : "border-slate-200 dark:border-slate-700"}`}
                >
                  <input
                    id={`${uid}-method-${m.id}`}
                    type="radio"
                    name={`${uid}-method`}
                    disabled={!m.available || !m.currencies.includes(currency)}
                    checked={method === m.id}
                    onChange={() => setMethod(m.id)}
                  />
                  {METHOD_ICON[m.id]}
                  <span>{isAr ? m.labelAr : m.labelEn}</span>
                </label>
              ))}
            </div>
          </fieldset>

          {error && (
            <p role="alert" className="lg:col-span-2 text-sm font-bold text-rose-600">
              {error}
            </p>
          )}
          <div className="lg:col-span-2">
            <button
              type="submit"
              disabled={busy || !selectedMethod?.available || !selectedMethod.currencies.includes(currency)}
              aria-label={isAr ? "إنشاء طلب الاشتراك" : "Create subscription order"}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-black px-6 py-3 min-h-11"
            >
              {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
              {isAr ? "متابعة إلى الدفع" : "Continue to payment"}
            </button>
          </div>
        </form>
      )}

      {order && (
        <div data-testid="subscription-order-card" className="card-surface rounded-3xl p-5 sm:p-7 space-y-4 border border-slate-200 dark:border-slate-800" aria-live="polite">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="font-black">{isAr ? "رقم الطلب" : "Order"}:</span>
            <bdi dir="ltr" className="font-mono">{order.id}</bdi>
            <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-3 py-1 text-xs font-bold">{order.status}</span>
            <bdi dir="ltr" className="font-mono">{formatMoney(order.amount, order.currency as CurrencyCode)} {order.currency}</bdi>
          </div>

          {order.status === "PENDING_PAYMENT" && instructions && (
            <p className="text-sm text-slate-600 dark:text-slate-300 whitespace-pre-line">{instructions}</p>
          )}

          {order.status === "PENDING_PAYMENT" && selectedMethod?.kind !== "gateway" && !order.checkoutUrl && (
            <form onSubmit={submitProof} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor={`${uid}-ref`} className={labelCls}>{isAr ? "رقم مرجع التحويل" : "Transfer reference"}</label>
                <input id={`${uid}-ref`} name="transferReference" dir="ltr" className={inputCls} required minLength={4} maxLength={80} value={proofRef} onChange={(e) => setProofRef(e.target.value)} />
              </div>
              <div>
                <label htmlFor={`${uid}-payer`} className={labelCls}>{isAr ? "اسم المحوِّل" : "Payer name"}</label>
                <input id={`${uid}-payer`} name="payerName" className={inputCls} maxLength={120} value={proofPayer} onChange={(e) => setProofPayer(e.target.value)} />
              </div>
              <div className="sm:col-span-2">
                <button type="submit" disabled={busy} aria-label={isAr ? "إرسال إثبات الدفع" : "Submit payment proof"} className="rounded-xl bg-emerald-600 text-white font-black px-5 py-2.5 min-h-11 disabled:opacity-60">
                  {isAr ? "إرسال إثبات الدفع" : "Submit payment proof"}
                </button>
              </div>
            </form>
          )}

          {order.status === "PENDING_VERIFICATION" && (
            <div className="space-y-2">
              <p className="text-sm font-bold text-amber-700 dark:text-amber-400">
                {isAr ? "تم استلام الإثبات وهو قيد المراجعة. سيصدر الترخيص تلقائياً عند الاعتماد." : "Proof received and under review. Your license will be issued automatically once approved."}
              </p>
              <button type="button" onClick={() => void refresh(order.id, token)} aria-label={isAr ? "تحديث حالة الطلب" : "Refresh order status"} className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-bold min-h-11">
                {isAr ? "تحديث الحالة" : "Refresh status"}
              </button>
            </div>
          )}

          {order.status === "LICENSE_ISSUED" && (
            <div className="space-y-3" data-testid="subscription-license-delivery">
              <p className="flex items-center gap-2 font-black text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
                {isAr ? "تم الدفع وإصدار الترخيص" : "Payment confirmed — license issued"}
              </p>
              <div className="text-sm">
                {isAr ? "الإيصال" : "Receipt"}: <bdi dir="ltr" className="font-mono">{order.receiptNo}</bdi>
                {" • "}
                <bdi dir="ltr" className="font-mono">{order.slug}.trading-ye.online</bdi>
              </div>
              <label htmlFor={`${uid}-key`} className={labelCls}>UASKEY</label>
              <textarea id={`${uid}-key`} name="uaskey" dir="ltr" readOnly rows={3} className={`${inputCls} font-mono text-xs`} value={uaskey} />
              <div className="flex flex-wrap gap-3">
                <button type="button" onClick={() => void copyKey()} aria-label={isAr ? "نسخ مفتاح الترخيص" : "Copy license key"} className="inline-flex items-center gap-2 rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-bold min-h-11">
                  <Copy className="w-4 h-4" aria-hidden="true" />
                  {copied ? (isAr ? "تم النسخ" : "Copied") : isAr ? "نسخ المفتاح" : "Copy key"}
                </button>
                <a href={api(`/api/public/subscriptions/${order.id}/delivery?token=${token}&type=uas`)} className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 text-white px-4 py-2 text-sm font-black min-h-11" aria-label={isAr ? "تنزيل ملف الترخيص uas" : "Download .uas license file"}>
                  <Download className="w-4 h-4" aria-hidden="true" />
                  {isAr ? "تنزيل ملف .uas" : "Download .uas"}
                </a>
                <a href={api(`/api/public/subscriptions/${order.id}/delivery?token=${token}&type=txt`)} className="inline-flex items-center gap-2 rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-bold min-h-11" aria-label={isAr ? "تنزيل إيصال وبيانات الدخول" : "Download receipt and credentials"}>
                  <Download className="w-4 h-4" aria-hidden="true" />
                  {isAr ? "الإيصال وبيانات الدخول" : "Receipt & credentials"}
                </a>
              </div>
            </div>
          )}

          {(order.status === "REJECTED" || order.status === "FAILED") && (
            <p role="alert" className="text-sm font-bold text-rose-600">
              {isAr ? "تعذر اعتماد الدفع. يرجى التواصل مع الدعم." : "Payment could not be confirmed. Please contact support."}
            </p>
          )}
          {error && <p role="alert" className="text-sm font-bold text-rose-600">{error}</p>}
        </div>
      )}
    </section>
  );
}
