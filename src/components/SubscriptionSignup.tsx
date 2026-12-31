"use client";

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { CheckCircle2, CreditCard, Download, ExternalLink, Landmark, Loader2, ShieldCheck, Store, Wallet } from "lucide-react";
import { getApiBaseUrl } from "@/lib/apiClient";
import { generateTenantSlug } from "@/lib/tenant/tenantSlug";
import { useProcessing } from "@/components/processing/ProcessingOverlayProvider";
import { PaymentAttachmentField } from "@/components/payments/PaymentAttachmentField";
import { applySuggestionsToForm, type PaymentFieldSuggestions } from "@/lib/attachments/paymentAttachment";
import {
  Bdi,
  CopyButton,
  CURRENCIES,
  CURRENCY_LABEL,
  formatMoney,
  type CurrencyCode,
} from "@/components/landing/landingUi";
import { SlideIn, Tilt3DCard, type SlideDirection } from "@/components/SlideMotion";

type PlanId = "starter" | "pro" | "enterprise";
type MethodId = "CARD_GATEWAY" | "BANK_TRANSFER" | "WALLET_TRANSFER";
type DirectMethodId = "kuraimi" | "bank_transfer" | "cash" | "CARD_GATEWAY";
type BillingCycle = "MONTHLY" | "ANNUAL";
type RegistrationMode = "trial_30d" | "paid_permanent";

interface PlanInfo {
  id: PlanId;
  nameAr: string;
  nameEn: string;
  prices: Record<CurrencyCode, number>;
  monthlyPrices: Record<CurrencyCode, number>;
  validityDays: number;
  monthlyValidityDays: number;
  users: number;
  branches: number;
}
interface AccountInfo {
  label: string;
  details: string;
}
interface MethodInfo {
  id: MethodId;
  kind: "gateway" | "manual";
  labelAr: string;
  labelEn: string;
  available: boolean;
  currencies: CurrencyCode[];
  accounts?: AccountInfo[];
}
interface OrderView {
  id: string;
  status: string;
  method?: string;
  amount: number;
  currency: string;
  slug: string;
  registrationMode?: RegistrationMode;
  billingStatus?: string;
  paymentMethodRaw?: string;
  paymentReference?: string | null;
  trialEndsAt?: string | null;
  checkoutUrl?: string;
  receiptNo?: string;
  licenseId?: string;
  proofSubmitted?: boolean;
  billingCycle?: string;
}

const ORDER_STATUS_META: Record<string, { ar: string; en: string; cls: string }> = {
  PENDING_PAYMENT: {
    ar: "بانتظار الدفع",
    en: "Awaiting payment",
    cls: "bg-slate-200 text-slate-900 dark:bg-slate-700 dark:text-slate-100",
  },
  PENDING_VERIFICATION: {
    ar: "قيد مراجعة الدفع",
    en: "Pending verification",
    cls: "bg-amber-500/20 text-amber-900 dark:text-amber-200",
  },
  PAID: {
    ar: "مدفوع — جارٍ إصدار الترخيص",
    en: "Paid — issuing license",
    cls: "bg-sky-500/20 text-sky-900 dark:text-sky-200",
  },
  LICENSE_ISSUED: {
    ar: "تم التفعيل وإصدار الترخيص",
    en: "License issued",
    cls: "bg-emerald-500/20 text-emerald-900 dark:text-emerald-200",
  },
  REJECTED: {
    ar: "مرفوض",
    en: "Rejected",
    cls: "bg-rose-500/20 text-rose-900 dark:text-rose-200",
  },
  FAILED: {
    ar: "فشل الدفع",
    en: "Payment failed",
    cls: "bg-rose-500/20 text-rose-900 dark:text-rose-200",
  },
};

function engineForDirectMethod(next: DirectMethodId): MethodId {
  if (next === "kuraimi") return "WALLET_TRANSFER";
  if (next === "bank_transfer" || next === "cash") return "BANK_TRANSFER";
  return "CARD_GATEWAY";
}

function defaultDirectMethodForEngine(engine: MethodId): DirectMethodId {
  if (engine === "WALLET_TRANSFER") return "kuraimi";
  if (engine === "BANK_TRANSFER") return "bank_transfer";
  return "CARD_GATEWAY";
}

const ORDER_STORAGE_KEY = "trading-ye:subscription-order";
const ROOT_DOMAIN = "trading-ye.online";

/** Commercial wholesale / partial-quantity trading feature bullets per tier. */
const TIER_FEATURES: Record<PlanId, { ar: string[]; en: string[] }> = {
  starter: {
    ar: ["مبيعات الجملة والكميات الجزئية بوحدات متعددة", "مخزون ومشتريات وفواتير بثلاث عملات", "كشوف حساب العملاء والموردين"],
    en: ["Wholesale & partial-quantity sales with multi-unit stock", "Inventory, purchasing & invoicing in three currencies", "Customer & supplier statements"],
  },
  pro: {
    ar: ["كل مزايا الأساسية", "بوابة العملاء وطلبات التوريد", "اعتمادات وتقارير مالية وتحليلية", "تطبيقا ويندوز وأندرويد"],
    en: ["Everything in Starter", "Client portal & goods requests", "Approvals, financial & analytical reports", "Windows & Android apps"],
  },
  enterprise: {
    ar: ["كل مزايا الاحترافية", "تعدد الفروع والمستودعات", "رقابة وصلاحيات متقدمة وسجل تدقيق", "دعم ذو أولوية"],
    en: ["Everything in Professional", "Multi-branch & multi-warehouse", "Advanced controls & audit trail", "Priority support"],
  },
};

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
  const [registrationMode, setRegistrationMode] = useState<RegistrationMode>("trial_30d");
  const [plan, setPlan] = useState<PlanId>("pro");
  const [method, setMethod] = useState<MethodId>("WALLET_TRANSFER");
  const [directMethod, setDirectMethod] = useState<DirectMethodId>("kuraimi");
  const [currency, setCurrency] = useState<CurrencyCode>("USD");
  const [cycle, setCycle] = useState<BillingCycle>("ANNUAL");
  const [companyName, setCompanyName] = useState("");
  const [preferredSlug, setPreferredSlug] = useState("");
  const [adminName, setAdminName] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [passwordMode, setPasswordMode] = useState<"auto" | "custom">("auto");
  const [adminPassword, setAdminPassword] = useState("");
  const [transferReference, setTransferReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [proofWarning, setProofWarning] = useState<string | null>(null);
  const [order, setOrder] = useState<OrderView | null>(null);
  const [token, setToken] = useState("");
  const [instructions, setInstructions] = useState("");
  const [idemKey, setIdemKey] = useState(() => newIdempotencyKey());
  const [proofRef, setProofRef] = useState("");
  const [proofPayer, setProofPayer] = useState("");
  const [uaskey, setUaskey] = useState("");
  const [slugCheck, setSlugCheck] = useState<{
    state: "idle" | "checking" | "available" | "unavailable";
    message?: string;
  }>({ state: "idle" });
  const proofEdited = useRef<Set<string>>(new Set());
  const processing = useProcessing();

  const api = useCallback((p: string) => `${getApiBaseUrl()}${p}`, []);

  const slugPreview = useMemo(() => {
    const preferred = preferredSlug.trim();
    if (preferred) return preferred;
    if (companyName.trim().length < 2) return "your-company";
    try {
      return generateTenantSlug(companyName, { rootDomain: ROOT_DOMAIN }).slug;
    } catch {
      return "your-company";
    }
  }, [preferredSlug, companyName]);

  useEffect(() => {
    const candidate = preferredSlug.trim().toLowerCase();
    if (!candidate) {
      return;
    }
    const timer = setTimeout(() => {
      setSlugCheck({ state: "checking" });
      void fetch(api(`/api/public/subscriptions/check-slug?slug=${encodeURIComponent(candidate)}`), {
        cache: "no-store",
      })
        .then((r) => r.json())
        .then(
          (d: {
            valid?: boolean;
            available?: boolean;
            messageAr?: string;
            messageEn?: string;
          }) => {
            if (d.valid && d.available) {
              setSlugCheck({
                state: "available",
                message: isAr ? d.messageAr : d.messageEn,
              });
            } else {
              setSlugCheck({
                state: "unavailable",
                message: isAr ? d.messageAr : d.messageEn,
              });
            }
          }
        )
        .catch(() => setSlugCheck({ state: "idle" }));
    }, 350);
    return () => clearTimeout(timer);
  }, [preferredSlug, api, isAr]);

  const refresh = useCallback(
    async (id: string, tk: string) => {
      setRefreshing(true);
      try {
        const res = await fetch(api(`/api/public/subscriptions/${id}?token=${tk}`), { cache: "no-store" });
        const data = (await res.json()) as { order?: OrderView; error?: string };
        if (!res.ok || !data.order) {
          setError(data.error || (isAr ? "تعذر تحديث حالة الطلب" : "Unable to refresh order status"));
          return;
        }
        setError(null);
        setToken(tk);
        setOrder(data.order);
        if (data.order.status === "LICENSE_ISSUED") {
          const del = await fetch(api(`/api/public/subscriptions/${id}/delivery?token=${tk}&type=key`), { cache: "no-store" });
          const dj = (await del.json()) as { uaskey?: string };
          if (dj.uaskey) setUaskey(dj.uaskey);
        }
      } catch {
        setError(isAr ? "تعذر الاتصال بالخادم" : "Network error");
      } finally {
        setRefreshing(false);
      }
    },
    [api, isAr]
  );

  useEffect(() => {
    fetch(api("/api/public/subscriptions"), { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { plans?: PlanInfo[]; methods?: MethodInfo[] }) => {
        const loadedMethods = d.methods || [];
        setPlans(d.plans || []);
        setMethods(loadedMethods);
        const walletOk = loadedMethods.some((m) => m.id === "WALLET_TRANSFER" && m.available);
        if (walletOk) {
          setMethod("WALLET_TRANSFER");
          setDirectMethod("kuraimi");
        } else {
          const first = loadedMethods.find((m) => m.available);
          if (first) {
            setMethod(first.id);
            setDirectMethod(defaultDirectMethodForEngine(first.id));
          }
        }
      })
      .catch(() => setError(isAr ? "تعذر تحميل الباقات" : "Unable to load plans"));
    try {
      const saved = JSON.parse(sessionStorage.getItem(ORDER_STORAGE_KEY) || "null") as { id: string; token: string } | null;
      if (saved?.id && saved?.token) {
        const { id, token: tk } = saved;
        fetch(api(`/api/public/subscriptions/${id}?token=${tk}`), { cache: "no-store" })
          .then((r) => r.json())
          .then((data: { order?: OrderView }) => {
            if (!data.order) return;
            setToken(tk);
            setOrder(data.order);
            if (data.order.status !== "LICENSE_ISSUED") return;
            return fetch(api(`/api/public/subscriptions/${id}/delivery?token=${tk}&type=key`), { cache: "no-store" })
              .then((r) => r.json())
              .then((dj: { uaskey?: string }) => {
                if (dj.uaskey) setUaskey(dj.uaskey);
              });
          })
          .catch(() => null);
      }
    } catch {
      // ignore corrupt storage
    }
  }, [api, isAr]);

  const selectedMethod = methods.find((m) => m.id === method);
  const selectedPlan = plans.find((p) => p.id === plan);
  const methodOk = Boolean(selectedMethod?.available && selectedMethod.currencies.includes(currency));
  const isManual = selectedMethod?.kind === "manual";
  const priceOf = (p: PlanInfo) => (cycle === "MONTHLY" ? p.monthlyPrices[currency] : p.prices[currency]);
  const daysOf = (p: PlanInfo) => (cycle === "MONTHLY" ? p.monthlyValidityDays : p.validityDays);
  const amountDue = registrationMode === "trial_30d" ? 0 : selectedPlan ? priceOf(selectedPlan) : 0;

  const selectDirectMethod = (next: DirectMethodId) => {
    setDirectMethod(next);
    setMethod(engineForDirectMethod(next));
  };

  const handleCurrencyChange = (nextCurrency: CurrencyCode) => {
    setCurrency(nextCurrency);
    const cur = methods.find((m) => m.id === method);
    if (cur && !cur.currencies.includes(nextCurrency)) {
      const alt = methods.find((m) => m.available && m.currencies.includes(nextCurrency));
      if (alt) {
        setMethod(alt.id);
        setDirectMethod(defaultDirectMethodForEngine(alt.id));
      }
    }
  };

  const handleResetOrder = () => {
    try {
      sessionStorage.removeItem(ORDER_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    setOrder(null);
    setToken("");
    setUaskey("");
    setInstructions("");
    setError(null);
    setProofWarning(null);
    setProofRef("");
    setProofPayer("");
    setTransferReference("");
    setIdemKey(newIdempotencyKey());
  };

  const settlementAccounts = useMemo(() => {
    const manual = methods.filter((m) => m.kind === "manual" && m.currencies.includes(currency));
    const ordered = [...manual].sort((a, b) => (a.id === method ? -1 : b.id === method ? 1 : 0));
    return ordered.flatMap((m) => (m.accounts || []).map((a) => ({ ...a, methodId: m.id, methodLabel: isAr ? m.labelAr : m.labelEn })));
  }, [methods, currency, method, isAr]);

  async function submitOrder(e: React.FormEvent) {
    e.preventDefault();
    if (preferredSlug.trim() && slugCheck.state === "unavailable") {
      setError(
        slugCheck.message ||
          (isAr ? "يرجى اختيار عنوان مساحة عمل متاح وغير محجوز" : "Please choose an available, non-reserved workspace address")
      );
      return;
    }
    if (passwordMode === "custom" && adminPassword.length < 8) {
      setError(isAr ? "كلمة المرور 8 أحرف على الأقل" : "Password must be at least 8 characters");
      return;
    }
    if (
      registrationMode === "paid_permanent" &&
      isManual &&
      transferReference.trim().length > 0 &&
      transferReference.trim().length < 4
    ) {
      setError(
        isAr
          ? "رقم مرجع التحويل يجب أن يكون 4 أحرف على الأقل"
          : "Transfer reference must be at least 4 characters"
      );
      return;
    }
    setBusy(true);
    setError(null);
    setProofWarning(null);
    const endOverlay = processing.begin({
      ar: registrationMode === "trial_30d" ? "جارٍ تفعيل التجربة المجانية 30 يوماً…" : "جارٍ إنشاء الطلب وتفعيل الاشتراك…",
      en: registrationMode === "trial_30d" ? "Activating 30-day free trial…" : "Creating your order & activating…",
    });
    try {
      const isPaid = registrationMode === "paid_permanent";
      const res = await fetch(api("/api/public/subscriptions"), {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": idemKey },
        body: JSON.stringify({
          registration_mode: registrationMode,
          plan,
          method: isPaid ? directMethod : "none",
          payment_method: isPaid ? directMethod : "none",
          currency,
          billingCycle: cycle,
          companyName,
          nameEn: companyName,
          preferredSlug,
          adminName,
          contactEmail,
          contactPhone,
          adminPassword: passwordMode === "custom" ? adminPassword : undefined,
          transferReference: isPaid && isManual ? transferReference : undefined,
          payment_reference: isPaid && isManual ? transferReference : undefined,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        order?: OrderView;
        accessToken?: string;
        instructionsAr?: string;
        instructionsEn?: string;
        proofWarning?: string;
        proofWarningCode?: string;
      };
      if (!res.ok || !data.order || !data.accessToken) {
        setError(data.error || (isAr ? "تعذر إنشاء الطلب" : "Could not create the order"));
        return;
      }
      setOrder(data.order);
      setToken(data.accessToken);
      setAdminPassword("");
      setInstructions((isAr ? data.instructionsAr : data.instructionsEn) || "");
      if (data.proofWarning) {
        const warningMsg =
          data.proofWarningCode === "DUPLICATE_REFERENCE"
            ? isAr
              ? "تم إنشاء الطلب ولكن رقم مرجع التحويل مستخدم مسبقاً. يرجى إدخال مرجع مختلف أدناه."
              : "Order created, but that transfer reference was already used. Please submit a different reference below."
            : data.proofWarningCode === "INVALID_REFERENCE"
              ? isAr
                ? "تم إنشاء الطلب ولكن رقم مرجع التحويل غير صالح (4 أحرف على الأقل). يرجى إعادة إدخاله أدناه."
                : "Order created, but the transfer reference is invalid (min 4 characters). Please submit it below."
              : data.proofWarning;
        setProofWarning(warningMsg);
      }
      sessionStorage.setItem(ORDER_STORAGE_KEY, JSON.stringify({ id: data.order.id, token: data.accessToken }));
      if (data.order.status === "LICENSE_ISSUED") {
        const del = await fetch(
          api(`/api/public/subscriptions/${data.order.id}/delivery?token=${data.accessToken}&type=key`),
          { cache: "no-store" }
        ).catch(() => null);
        if (del?.ok) {
          const dj = (await del.json()) as { uaskey?: string };
          if (dj.uaskey) setUaskey(dj.uaskey);
        }
      }
      if (data.order.checkoutUrl) window.location.assign(data.order.checkoutUrl);
    } catch {
      setError(isAr ? "تعذر الاتصال بالخادم" : "Network error");
    } finally {
      endOverlay();
      setBusy(false);
    }
  }

  /** Uploads the proof to the order and returns advisory OCR suggestions. */
  async function processProofFile(file: File) {
    if (!order) return null;
    try {
      const form = new FormData();
      form.append("token", token);
      form.append("file", file);
      const res = await fetch(api(`/api/public/subscriptions/${order.id}/attachment`), {
        method: "POST",
        headers: { "x-order-token": token },
        body: form,
      });
      const data = (await res.json()) as {
        error?: string;
        attachment?: { id: string };
        ocr?: { text?: string; fields?: PaymentFieldSuggestions };
      };
      if (!res.ok) {
        setError(data.error || (isAr ? "تعذر رفع المرفق" : "Could not upload the attachment"));
        return null;
      }
      return { attachmentId: data.attachment?.id, text: data.ocr?.text, fields: data.ocr?.fields };
    } catch {
      return null;
    }
  }

  function applyProofOcr(fields: PaymentFieldSuggestions) {
    const { values } = applySuggestionsToForm(
      { reference: proofRef, payer: proofPayer },
      proofEdited.current,
      fields,
      { reference: "reference", sender: "payer" }
    );
    setProofRef(values.reference);
    setProofPayer(values.payer);
  }

  async function submitProof(e: React.FormEvent) {
    e.preventDefault();
    if (!order) return;
    if (proofRef.trim().length < 4) {
      setError(
        isAr
          ? "رقم مرجع التحويل يجب أن يكون 4 أحرف على الأقل"
          : "Transfer reference must be at least 4 characters"
      );
      return;
    }
    setBusy(true);
    setError(null);
    const endOverlay = processing.begin({ ar: "جارٍ إرسال إثبات الدفع…", en: "Submitting payment proof…" });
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
      setProofWarning(null);
      setOrder(data.order);
    } catch {
      setError(isAr ? "تعذر الاتصال بالخادم" : "Network error");
    } finally {
      endOverlay();
      setBusy(false);
    }
  }

  const inputCls =
    "w-full rounded-xl border border-slate-400 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-50 px-3 py-2.5 text-sm min-h-11 focus:outline-none focus:ring-2 focus:ring-emerald-600";
  const labelCls = "block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1";
  const copyLabel = isAr ? "نسخ" : "Copy";
  const copiedLabel = isAr ? "تم النسخ" : "Copied";

  return (
    <section
      id="subscribe"
      data-testid="landing-subscription-section"
      dir={isAr ? "rtl" : "ltr"}
      aria-labelledby={`${uid}-title`}
      className="max-w-7xl mx-auto px-4 sm:px-8 py-10 space-y-6"
    >
      <div className="flex flex-wrap items-end justify-between gap-4">
        <SlideIn direction="curtain-up" className="space-y-1">
          <h2 id={`${uid}-title`} className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white">
            {isAr ? "سجّل وفعّل منشأتك التجارية (تجربة 30 يوماً أو اشتراك دائم)" : "Register & activate your trading workspace (30-Day Trial or Permanent)"}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {isAr
              ? "ابدأ فوراً بتجربة مجانية 30 يوماً بدون دفع مسبق، أو اختر التسجيل الدائم والدفع المباشر لإصدار ترخيصك الدائم."
              : "Start immediately with a 30-day free trial at zero upfront fee, or choose permanent registration & direct payment."}
          </p>
        </SlideIn>

        <SlideIn direction="from-top-right" delayMs={90} className="flex flex-wrap items-center gap-3">
        <fieldset data-testid="subscription-cycle-switch" className="flex items-center gap-1 rounded-xl border border-slate-300 dark:border-slate-600 p-1 bg-white dark:bg-slate-900">
          <legend className="sr-only">{isAr ? "دورة الفوترة" : "Billing cycle"}</legend>
          {(["MONTHLY", "ANNUAL"] as BillingCycle[]).map((c) => (
            <label
              key={c}
              htmlFor={`${uid}-cycle-${c}`}
              className={`cursor-pointer rounded-lg px-3.5 py-2 text-xs font-black min-h-9 flex items-center ${cycle === c ? "bg-emerald-600 text-white" : "text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"}`}
            >
              <input id={`${uid}-cycle-${c}`} type="radio" name="billingCycle" className="sr-only" value={c} checked={cycle === c} onChange={() => setCycle(c)} />
              {c === "MONTHLY" ? (isAr ? "شهري (30 يوماً)" : "Monthly (30 days)") : isAr ? "سنوي (365 يوماً)" : "Annual (365 days)"}
            </label>
          ))}
        </fieldset>
        <fieldset data-testid="subscription-currency-switch" className="flex items-center gap-1 rounded-xl border border-slate-300 dark:border-slate-600 p-1 bg-white dark:bg-slate-900">
          <legend className="sr-only">{isAr ? "عملة الدفع" : "Payment currency"}</legend>
          {CURRENCIES.map((c) => (
            <label
              key={c}
              htmlFor={`${uid}-cur-${c}`}
              title={isAr ? CURRENCY_LABEL[c].ar : CURRENCY_LABEL[c].en}
              className={`cursor-pointer rounded-lg px-3.5 py-2 text-xs font-black min-h-9 flex items-center ${currency === c ? "bg-emerald-600 text-white" : "text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"}`}
            >
              <input
                id={`${uid}-cur-${c}`}
                type="radio"
                name="currency"
                className="sr-only"
                value={c}
                checked={currency === c}
                onChange={() => handleCurrencyChange(c)}
              />
              <Bdi>{c}</Bdi>
            </label>
          ))}
        </fieldset>
        </SlideIn>
      </div>

      {!order && (
        <>
          <fieldset className="space-y-2">
            <legend className="sr-only">{isAr ? "الباقة" : "Plan"}</legend>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4" data-testid="subscription-tier-cards">
              {plans.map((p, idx) => {
                const active = plan === p.id;
                const bullets = TIER_FEATURES[p.id][isAr ? "ar" : "en"];
                const tierDirs: SlideDirection[] = ["from-bottom-left", "zoom-in", "from-bottom-right"];
                return (
                  <SlideIn
                    key={p.id}
                    direction={tierDirs[idx % tierDirs.length]}
                    delayMs={idx * 90}
                    className="h-full"
                  >
                    <Tilt3DCard maxTiltDeg={5} className="h-full">
                      <label
                        htmlFor={`${uid}-plan-${p.id}`}
                        data-testid={`tier-card-${p.id}`}
                        className={`relative cursor-pointer rounded-2xl border-2 p-5 flex flex-col gap-3 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-50 transition h-full ${active ? "border-emerald-600 shadow-lg" : "border-slate-300 dark:border-slate-700 hover:border-emerald-500"}`}
                      >
                    <input
                      id={`${uid}-plan-${p.id}`}
                      type="radio"
                      name="plan"
                      value={p.id}
                      className="sr-only"
                      checked={active}
                      onChange={() => setPlan(p.id)}
                    />
                    {p.id === "pro" && (
                      <span className="absolute -top-3 start-4 rounded-full bg-amber-500 text-slate-900 text-[10px] font-black px-3 py-1">
                        {isAr ? "الأكثر طلباً" : "Most popular"}
                      </span>
                    )}
                    <div className="flex items-center justify-between">
                      <span className="text-base font-black">{isAr ? p.nameAr : p.nameEn}</span>
                      {active && <CheckCircle2 className="w-5 h-5 text-emerald-600" aria-hidden="true" />}
                    </div>
                    <div>
                      <span className="text-2xl font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
                        <Bdi>{formatMoney(priceOf(p), currency)}</Bdi>
                      </span>{" "}
                      <span className="text-xs font-bold text-slate-600 dark:text-slate-300">
                        <Bdi>{currency}</Bdi> / {cycle === "MONTHLY" ? (isAr ? "شهر" : "month") : isAr ? "سنة" : "year"}
                      </span>
                    </div>
                    <dl className="grid grid-cols-3 gap-2 text-center text-[11px] border-y border-slate-200 dark:border-slate-700 py-2">
                      <div>
                        <dt className="text-slate-500 dark:text-slate-400">{isAr ? "مستخدمون" : "Users"}</dt>
                        <dd className="font-black text-sm tabular-nums"><Bdi>{p.users}</Bdi></dd>
                      </div>
                      <div>
                        <dt className="text-slate-500 dark:text-slate-400">{isAr ? "فروع" : "Branches"}</dt>
                        <dd className="font-black text-sm tabular-nums"><Bdi>{p.branches}</Bdi></dd>
                      </div>
                      <div>
                        <dt className="text-slate-500 dark:text-slate-400">{isAr ? "مدة (يوم)" : "Days"}</dt>
                        <dd className="font-black text-sm tabular-nums"><Bdi>{daysOf(p)}</Bdi></dd>
                      </div>
                    </dl>
                    <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-200">
                      {bullets.map((b) => (
                        <li key={b} className="flex items-start gap-2">
                          <CheckCircle2 className="w-3.5 h-3.5 mt-0.5 text-emerald-600 shrink-0" aria-hidden="true" />
                          <span>{b}</span>
                        </li>
                      ))}
                    </ul>
                      </label>
                    </Tilt3DCard>
                  </SlideIn>
                );
              })}
            </div>
          </fieldset>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            <SlideIn direction="perspective-rise" delayMs={60}>
            <form
              onSubmit={submitOrder}
              data-testid="subscription-activation-form"
              aria-label={isAr ? "نموذج التفعيل الفوري" : "Instant activation form"}
              className="card-surface rounded-3xl p-5 sm:p-6 grid grid-cols-1 sm:grid-cols-2 gap-4 border border-slate-300 dark:border-slate-700"
            >
              <h3 className="sm:col-span-2 font-black text-sm text-slate-900 dark:text-white">
                {isAr ? "التفعيل الفوري — اختر مسار التسجيل" : "Instant activation — choose registration mode"}
              </h3>

              <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  data-testid="reg-mode-trial-30d"
                  onClick={() => setRegistrationMode("trial_30d")}
                  className={`text-start rounded-2xl border-2 p-3.5 transition ${
                    registrationMode === "trial_30d"
                      ? "border-emerald-600 bg-emerald-50/70 dark:bg-emerald-950/35"
                      : "border-slate-300 dark:border-slate-700 hover:border-emerald-500"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-black text-xs sm:text-sm text-slate-900 dark:text-white">
                      {isAr ? "تجربة مجانية 30 يوماً" : "30-Day Free Trial"}
                    </span>
                    <span className="rounded-full bg-emerald-600/15 text-emerald-800 dark:text-emerald-300 px-2 py-0.5 text-[10px] font-black tabular-nums">
                      {isAr ? "0 رسوم الآن" : "0 Upfront"}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-1">
                    {isAr
                      ? "تفعيل فوري لمساحة العمل لمدة 30 يوماً بدون دفع مسبق."
                      : "Immediate workspace activation for 30 days with no upfront fee."}
                  </p>
                </button>

                <button
                  type="button"
                  data-testid="reg-mode-paid-permanent"
                  onClick={() => setRegistrationMode("paid_permanent")}
                  className={`text-start rounded-2xl border-2 p-3.5 transition ${
                    registrationMode === "paid_permanent"
                      ? "border-emerald-600 bg-emerald-50/70 dark:bg-emerald-950/35"
                      : "border-slate-300 dark:border-slate-700 hover:border-emerald-500"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-black text-xs sm:text-sm text-slate-900 dark:text-white">
                      {isAr ? "اشتراك دائم ودفع مباشر" : "Permanent Registration & Direct Payment"}
                    </span>
                    <span className="rounded-full bg-indigo-600/15 text-indigo-800 dark:text-indigo-300 px-2 py-0.5 text-[10px] font-black">
                      {isAr ? "دائم" : "Permanent"}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-1">
                    {isAr
                      ? "اختر الباقة ودورة الفوترة والعملة ووسيلة الدفع وسجل المرجع."
                      : "Select plan tier, billing cycle, currency, payment method & transfer reference."}
                  </p>
                </button>
              </div>

              <div
                data-testid="trial-30d-banner"
                className="sm:col-span-2 rounded-2xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-950 dark:text-emerald-100 space-y-1"
              >
                <p className="font-black">
                  {registrationMode === "trial_30d"
                    ? isAr
                      ? "فترة تجريبية مجانية لمدة شهر واحد (30 يوماً) عند التسجيل"
                      : "1-Month (30-Day) Free Trial Included on Registration"
                    : isAr
                      ? "اشتراك دائم ودفع مباشر — بدون انتهاء تجريبي"
                      : "Permanent Direct Registration & Payment — No Trial Expiry"}
                </p>
                <p className="text-[11px] opacity-90">
                  {registrationMode === "trial_30d"
                    ? isAr
                      ? "تبدأ مساحة عملك فوراً بحالة تجريبية لمدة 30 يوماً، وفي حال عدم تأكيد السداد قبل انتهاء المدة يتم إيقاف الحساب مؤقتاً (SUSPENDED) ثم إعادة تفعيله تلقائياً فور تأكيد الدفع."
                      : "Your workspace starts immediately on a 30-day trial; if payment is not confirmed by day 30, the workspace moves to SUSPENDED and reactivates once payment is confirmed."
                    : isAr
                      ? "يتم حساب الرسوم مباشرة حسب الباقة والعملة ودورة الفوترة المختارة، مع إمكانية إدخال مرجع الحوالة للتحقق."
                      : "Fee is calculated live from your selected tier, billing cycle, and currency, with optional transfer reference for verification."}
                </p>
              </div>

              {registrationMode === "paid_permanent" && (
                <div
                  data-testid="paid-permanent-config"
                  className="sm:col-span-2 rounded-2xl border border-emerald-500/35 bg-emerald-50/40 dark:bg-slate-900/70 p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-700">
                    <span className="text-xs font-black text-slate-900 dark:text-white">
                      {isAr ? "تفاصيل الباقة والدفع المباشر" : "Plan & Direct Payment Details"}
                    </span>
                    <span
                      data-testid="calculated-plan-fee"
                      className="font-mono text-sm font-black text-emerald-700 dark:text-emerald-400 tabular-nums"
                    >
                      <Bdi>{formatMoney(amountDue, currency)} {currency}</Bdi>
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <label htmlFor={`${uid}-direct-plan`} className={labelCls}>
                        {isAr ? "الباقة" : "Plan tier"}
                      </label>
                      <select name="fld_subscriptionsignup_1"
                        id={`${uid}-direct-plan`}
                        value={plan}
                        onChange={(e) => setPlan(e.target.value as PlanId)}
                        className={inputCls}
                      >
                        {(plans.length > 0
                          ? plans
                          : ([
                              { id: "starter", nameAr: "الأساسية", nameEn: "Starter" },
                              { id: "pro", nameAr: "الاحترافية", nameEn: "Professional" },
                              { id: "enterprise", nameAr: "المؤسسية", nameEn: "Enterprise" },
                            ] as Array<{ id: PlanId; nameAr: string; nameEn: string }>)
                        ).map((p) => (
                          <option key={p.id} value={p.id}>
                            {isAr ? p.nameAr : p.nameEn}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label htmlFor={`${uid}-direct-cycle`} className={labelCls}>
                        {isAr ? "دورة الفوترة" : "Billing cycle"}
                      </label>
                      <select name="fld_subscriptionsignup_2"
                        id={`${uid}-direct-cycle`}
                        value={cycle}
                        onChange={(e) => setCycle(e.target.value as BillingCycle)}
                        className={inputCls}
                      >
                        <option value="MONTHLY">{isAr ? "شهري (30 يوماً)" : "Monthly (30 days)"}</option>
                        <option value="ANNUAL">{isAr ? "سنوي (365 يوماً)" : "Annual (365 days)"}</option>
                      </select>
                    </div>

                    <div>
                      <label htmlFor={`${uid}-direct-currency`} className={labelCls}>
                        {isAr ? "العملة" : "Currency"}
                      </label>
                      <select name="fld_subscriptionsignup_3"
                        id={`${uid}-direct-currency`}
                        value={currency}
                        onChange={(e) => handleCurrencyChange(e.target.value as CurrencyCode)}
                        className={inputCls}
                      >
                        {CURRENCIES.map((c) => (
                          <option key={c} value={c}>
                            {c} — {isAr ? CURRENCY_LABEL[c].ar : CURRENCY_LABEL[c].en}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              )}

              <div className="sm:col-span-2">
                <label htmlFor={`${uid}-company`} className={labelCls}>{isAr ? "اسم المنشأة التجارية" : "Organization name"}</label>
                <input id={`${uid}-company`} name="companyName" className={inputCls} required minLength={2} maxLength={150} value={companyName} onChange={(e) => setCompanyName(e.target.value)} autoComplete="organization" />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor={`${uid}-slug`} className={labelCls}>{isAr ? "عنوان مساحة العمل (اختياري)" : "Workspace address (optional)"}</label>
                <input
                  id={`${uid}-slug`}
                  name="preferredSlug"
                  dir="ltr"
                  className={inputCls}
                  pattern="[a-z0-9-]{3,32}"
                  maxLength={32}
                  value={preferredSlug}
                  onChange={(e) => {
                    const next = e.target.value.toLowerCase();
                    setPreferredSlug(next);
                    if (!next.trim()) setSlugCheck({ state: "idle" });
                  }}
                  placeholder="my-company"
                  aria-describedby={`${uid}-slug-hint`}
                />
                <div id={`${uid}-slug-hint`} className="text-[11px] mt-1 flex flex-wrap items-center justify-between gap-2 text-slate-600 dark:text-slate-300" data-testid="slug-preview">
                  <span>
                    {isAr ? "معاينة:" : "Preview:"} <Bdi mono>{slugPreview}.{ROOT_DOMAIN}</Bdi>
                  </span>
                  {preferredSlug.trim() && slugCheck.state === "checking" && (
                    <span className="inline-flex items-center gap-1 text-slate-500 font-bold">
                      <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                      {isAr ? "جارٍ التحقق من التوفر..." : "Checking availability..."}
                    </span>
                  )}
                  {preferredSlug.trim() && slugCheck.state === "available" && (
                    <span data-testid="slug-status-available" className="text-emerald-700 dark:text-emerald-400 font-black">
                      {slugCheck.message}
                    </span>
                  )}
                  {preferredSlug.trim() && slugCheck.state === "unavailable" && (
                    <span data-testid="slug-status-unavailable" className="text-rose-700 dark:text-rose-400 font-black">
                      {slugCheck.message}
                    </span>
                  )}
                </div>
              </div>

              <div>
                <label htmlFor={`${uid}-owner`} className={labelCls}>{isAr ? "اسم المالك / المدير" : "Owner / admin name"}</label>
                <input id={`${uid}-owner`} name="adminName" className={inputCls} required minLength={2} maxLength={100} value={adminName} onChange={(e) => setAdminName(e.target.value)} autoComplete="name" />
              </div>
              <div>
                <label htmlFor={`${uid}-phone`} className={labelCls}>{isAr ? "الجوال / واتساب" : "Mobile / WhatsApp"}</label>
                <input id={`${uid}-phone`} name="contactPhone" dir="ltr" type="tel" inputMode="tel" className={inputCls} value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} autoComplete="tel" />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor={`${uid}-email`} className={labelCls}>{isAr ? "البريد الإلكتروني" : "Email"}</label>
                <input id={`${uid}-email`} name="contactEmail" dir="ltr" type="email" className={inputCls} required value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} autoComplete="email" />
              </div>

              <fieldset className="sm:col-span-2 space-y-2">
                <legend className={labelCls}>{isAr ? "كلمة مرور المدير" : "Admin password"}</legend>
                <div className="flex flex-wrap gap-4 text-xs text-slate-800 dark:text-slate-100">
                  <label htmlFor={`${uid}-pw-auto`} className="flex items-center gap-2 min-h-9">
                    <input id={`${uid}-pw-auto`} type="radio" name="passwordMode" value="auto" checked={passwordMode === "auto"} onChange={() => setPasswordMode("auto")} />
                    {isAr ? "توليد تلقائي آمن" : "Auto-generate (recommended)"}
                  </label>
                  <label htmlFor={`${uid}-pw-custom`} className="flex items-center gap-2 min-h-9">
                    <input id={`${uid}-pw-custom`} type="radio" name="passwordMode" value="custom" checked={passwordMode === "custom"} onChange={() => setPasswordMode("custom")} />
                    {isAr ? "اختيار كلمة مرور" : "Choose my own"}
                  </label>
                </div>
                {passwordMode === "custom" && (
                  <div>
                    <label htmlFor={`${uid}-pw`} className={labelCls}>{isAr ? "كلمة المرور (8 أحرف فأكثر)" : "Password (8+ characters)"}</label>
                    <input id={`${uid}-pw`} name="adminPassword" dir="ltr" type="password" minLength={8} maxLength={64} required className={inputCls} value={adminPassword} onChange={(e) => setAdminPassword(e.target.value)} autoComplete="new-password" />
                  </div>
                )}
              </fieldset>

              {registrationMode === "paid_permanent" && (
                <>
                  <fieldset className="sm:col-span-2 space-y-2">
                    <legend className={labelCls}>{isAr ? "طريقة الدفع المباشر" : "Direct payment method"}</legend>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {(
                        [
                          { id: "kuraimi" as const, engine: "WALLET_TRANSFER" as const, ar: "بنك الكريمي (Kuraimi)", en: "Kuraimi" },
                          { id: "bank_transfer" as const, engine: "BANK_TRANSFER" as const, ar: "تحويل بنكي", en: "Bank Transfer" },
                          { id: "cash" as const, engine: "BANK_TRANSFER" as const, ar: "نقدي مباشر", en: "Cash" },
                        ] as const
                      ).map((opt) => {
                        const eng = methods.find((m) => m.id === opt.engine);
                        const enabled = !eng || (eng.available && eng.currencies.includes(currency));
                        return (
                          <label
                            key={opt.id}
                            htmlFor={`${uid}-method-${opt.id}`}
                            className={`flex items-center gap-2 rounded-xl border p-2.5 text-xs font-bold min-h-11 text-slate-900 dark:text-slate-50 ${enabled ? "cursor-pointer" : "opacity-50 cursor-not-allowed"} ${directMethod === opt.id ? "border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40" : "border-slate-300 dark:border-slate-600"}`}
                          >
                            <input
                              id={`${uid}-method-${opt.id}`}
                              type="radio"
                              name="method"
                              value={opt.id}
                              disabled={!enabled}
                              checked={directMethod === opt.id}
                              onChange={() => selectDirectMethod(opt.id)}
                            />
                            {METHOD_ICON[opt.engine]}
                            <span>{isAr ? opt.ar : opt.en}</span>
                          </label>
                        );
                      })}
                      {methods
                        .filter((m) => m.id === "CARD_GATEWAY" && m.available)
                        .map((m) => {
                          const enabled = m.currencies.includes(currency);
                          return (
                            <label
                              key={m.id}
                              htmlFor={`${uid}-method-${m.id}`}
                              className={`flex items-center gap-2 rounded-xl border p-2.5 text-xs font-bold min-h-11 text-slate-900 dark:text-slate-50 ${enabled ? "cursor-pointer" : "opacity-50 cursor-not-allowed"} ${directMethod === m.id ? "border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40" : "border-slate-300 dark:border-slate-600"}`}
                            >
                              <input
                                id={`${uid}-method-${m.id}`}
                                type="radio"
                                name="method"
                                value={m.id}
                                disabled={!enabled}
                                checked={directMethod === m.id}
                                onChange={() => selectDirectMethod("CARD_GATEWAY")}
                              />
                              {METHOD_ICON[m.id]}
                              <span>{isAr ? m.labelAr : m.labelEn}</span>
                            </label>
                          );
                        })}
                    </div>
                  </fieldset>

                  {isManual && (
                    <div className="sm:col-span-2">
                      <label htmlFor={`${uid}-tref`} className={labelCls}>{isAr ? "رقم مرجع التحويل (اختياري)" : "Transfer reference (optional)"}</label>
                      <input
                        id={`${uid}-tref`}
                        name="transferReference"
                        data-testid="payment-reference-input"
                        dir="ltr"
                        className={inputCls}
                        maxLength={80}
                        value={transferReference}
                        onChange={(e) => setTransferReference(e.target.value)}
                      />
                    </div>
                  )}
                </>
              )}

              {error && (
                <p role="alert" className="sm:col-span-2 text-sm font-bold text-rose-700 dark:text-rose-400">{error}</p>
              )}
              <div className="sm:col-span-2 flex flex-wrap items-center gap-4">
                <button
                  type="submit"
                  disabled={busy || !selectedPlan || (registrationMode === "paid_permanent" && !methodOk)}
                  aria-label={
                    registrationMode === "trial_30d"
                      ? isAr
                        ? "بدء التجربة المجانية 30 يوماً"
                        : "Start 30-day free trial"
                      : isAr
                        ? "إنشاء طلب الاشتراك الدائم"
                        : "Create permanent subscription order"
                  }
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white font-black px-6 py-3 min-h-11"
                >
                  {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                  {registrationMode === "trial_30d"
                    ? isAr
                      ? "تفعيل التجربة المجانية 30 يوماً الآن"
                      : "Start 30-Day Free Trial Now"
                    : isAr
                      ? "متابعة وتفعيل الاشتراك الدائم"
                      : "Continue & Activate Permanent Store"}
                </button>
                {selectedPlan && (
                  <span className="text-sm font-black text-slate-900 dark:text-white tabular-nums">
                    {isAr ? "الإجمالي:" : "Total:"}{" "}
                    <Bdi>
                      {registrationMode === "trial_30d"
                        ? isAr
                          ? "0 (مجاناً لمدة 30 يوماً)"
                          : "0 (Free for 30 days)"
                        : `${formatMoney(amountDue, currency)} ${currency}`}
                    </Bdi>
                  </span>
                )}
              </div>
            </form>
            </SlideIn>

            <SlideIn direction="swivel-3d" delayMs={140}>
            <aside
              data-testid="subscription-settlement-accounts"
              aria-label={isAr ? "حسابات التسوية الرسمية" : "Official settlement accounts"}
              className="card-surface rounded-3xl p-5 sm:p-6 space-y-4 border border-slate-300 dark:border-slate-700"
            >
              <h3 className="font-black text-sm text-slate-900 dark:text-white">
                {isAr ? "حسابات التسوية الرسمية" : "Official settlement accounts"}
              </h3>
              {selectedPlan && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-100 dark:bg-slate-800 p-3 text-sm">
                  <span className="text-slate-700 dark:text-slate-200">{isAr ? "المبلغ المطلوب" : "Amount due"}</span>
                  <span className="font-black text-slate-900 dark:text-white tabular-nums">
                    <Bdi>
                      {registrationMode === "trial_30d"
                        ? isAr
                          ? "0 (مجاناً لمدة 30 يوماً)"
                          : "0 (Free for 30 days)"
                        : `${formatMoney(amountDue, currency)} ${currency}`}
                    </Bdi>
                  </span>
                  {amountDue > 0 && <CopyButton value={String(amountDue)} label={copyLabel} copiedLabel={copiedLabel} />}
                </div>
              )}
              {settlementAccounts.length > 0 ? (
                <ul className="space-y-3">
                  {settlementAccounts.map((a, i) => (
                    <li key={`${a.methodId}-${i}`} className="rounded-xl border border-slate-300 dark:border-slate-600 p-3 space-y-1.5">
                      <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">{a.methodLabel}</div>
                      <div className="text-sm font-black text-slate-900 dark:text-white">{a.label}</div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Bdi mono className="text-sm text-slate-800 dark:text-slate-100 break-all">{a.details}</Bdi>
                        <CopyButton value={a.details} label={copyLabel} copiedLabel={copiedLabel} />
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-slate-700 dark:text-slate-200" data-testid="settlement-accounts-empty">
                  {isAr
                    ? "ستظهر هنا بيانات الحسابات والمحافظ الرسمية فور اعتمادها من إدارة المنصة. يمكنك الدفع بالبطاقة عند توفرها."
                    : "Official bank and wallet details will appear here once published by the platform administrator. Card payment is available when enabled."}
                </p>
              )}
              <p className="text-[11px] text-slate-600 dark:text-slate-300">
                {isAr
                  ? "بعد التحويل أدخل رقم المرجع؛ يتم الإصدار تلقائياً عند اعتماد الدفع."
                  : "After transferring, enter the reference; your license is issued automatically once payment is approved."}
              </p>
            </aside>
            </SlideIn>
          </div>
        </>
      )}

      {order && (() => {
        const statusMeta = ORDER_STATUS_META[order.status] ?? {
          ar: order.status,
          en: order.status,
          cls: "bg-slate-200 dark:bg-slate-700 text-slate-900 dark:text-slate-100",
        };
        const orderIsManual = order.method
          ? order.method === "BANK_TRANSFER" || order.method === "WALLET_TRANSFER"
          : isManual;
        return (
        <div data-testid="subscription-order-card" className="card-surface rounded-3xl p-5 sm:p-7 space-y-4 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-50" aria-live="polite">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="font-black">{isAr ? "رقم مرجع الطلب" : "Order Reference"}:</span>
            <Bdi mono>{order.id}</Bdi>
            <CopyButton value={order.id} label={copyLabel} copiedLabel={copiedLabel} />
            <span data-status={order.status} className={`rounded-full px-3 py-1 text-xs font-bold ${statusMeta.cls}`}>
              {isAr ? statusMeta.ar : statusMeta.en}
            </span>
            <Bdi mono className="tabular-nums">{formatMoney(order.amount, order.currency as CurrencyCode)} {order.currency}</Bdi>
            {order.registrationMode === "trial_30d" ? (
              <span className="rounded-full bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 px-2.5 py-0.5 text-xs font-bold">
                {isAr
                  ? `تجربة 30 يوماً${order.trialEndsAt ? ` · حتى ${order.trialEndsAt.slice(0, 10)}` : ""}`
                  : `30-Day Trial${order.trialEndsAt ? ` · Ends ${order.trialEndsAt.slice(0, 10)}` : ""}`}
              </span>
            ) : (
              order.billingCycle && (
                <span className="text-xs font-bold">
                  {order.billingCycle === "MONTHLY" ? (isAr ? "شهري" : "Monthly") : isAr ? "سنوي" : "Annual"}
                  {order.paymentReference ? ` · Ref: ${order.paymentReference}` : ""}
                </span>
              )
            )}
          </div>

          {proofWarning && (
            <p role="status" className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs font-bold text-amber-900 dark:text-amber-200">
              {proofWarning}
            </p>
          )}

          {order.status === "PENDING_PAYMENT" && instructions && (
            <p className="text-sm whitespace-pre-line">{instructions}</p>
          )}

          {order.status === "PENDING_PAYMENT" && orderIsManual && !order.checkoutUrl && (
            <form onSubmit={submitProof} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor={`${uid}-ref`} className={labelCls}>{isAr ? "رقم مرجع التحويل" : "Transfer reference"}</label>
                <input id={`${uid}-ref`} name="proofReference" dir="ltr" className={inputCls} required minLength={4} maxLength={80} value={proofRef} onChange={(e) => {
                  proofEdited.current.add("reference");
                  setProofRef(e.target.value);
                }} />
              </div>
              <div>
                <label htmlFor={`${uid}-payer`} className={labelCls}>{isAr ? "اسم المحوِّل" : "Payer name"}</label>
                <input id={`${uid}-payer`} name="payerName" className={inputCls} maxLength={120} value={proofPayer} onChange={(e) => {
                  proofEdited.current.add("payer");
                  setProofPayer(e.target.value);
                }} />
              </div>
              <div className="sm:col-span-2">
                <PaymentAttachmentField
                  isAr={isAr}
                  idPrefix={`${uid}-proof`}
                  process={processProofFile}
                  onSuggestions={applyProofOcr}
                />
              </div>
              <div className="sm:col-span-2">
                <button type="submit" disabled={busy} aria-label={isAr ? "إرسال إثبات الدفع" : "Submit payment proof"} className="rounded-xl bg-emerald-700 text-white font-black px-5 py-2.5 min-h-11 disabled:opacity-60">
                  {isAr ? "إرسال إثبات الدفع" : "Submit payment proof"}
                </button>
              </div>
            </form>
          )}

          {order.status === "PENDING_VERIFICATION" && (
            <div className="space-y-2">
              <p className="text-sm font-bold text-amber-800 dark:text-amber-300">
                {isAr ? "تم استلام الإثبات وهو قيد المراجعة. سيصدر الترخيص تلقائياً عند الاعتماد." : "Proof received and under review. Your license will be issued automatically once approved."}
              </p>
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void refresh(order.id, token)}
                aria-label={isAr ? "تحديث حالة الطلب" : "Refresh order status"}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-400 dark:border-slate-600 px-4 py-2 text-sm font-bold min-h-11 disabled:opacity-60"
              >
                {refreshing && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                {isAr ? "تحديث الحالة" : "Refresh status"}
              </button>
            </div>
          )}

          {order.status === "LICENSE_ISSUED" && (
            <div className="space-y-4" data-testid="subscription-license-delivery">
              <p className="flex items-center gap-2 font-black text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
                {order.registrationMode === "trial_30d"
                  ? isAr
                    ? "تم تفعيل التجربة المجانية 30 يوماً وإصدار الترخيص"
                    : "30-Day Free Trial Activated — License Issued"
                  : isAr
                    ? "تم الدفع وإصدار الترخيص"
                    : "Payment confirmed — license issued"}
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <a
                  href={`https://${order.slug}.${ROOT_DOMAIN}/admin`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-2xl border-2 border-emerald-600/40 bg-emerald-50/70 dark:bg-emerald-950/30 p-3.5 hover:border-emerald-600 transition space-y-1"
                >
                  <div className="flex items-center justify-between gap-2 text-emerald-800 dark:text-emerald-300 font-black text-xs">
                    <span className="inline-flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                      {isAr ? "لوحة إدارة المنشأة" : "Workspace Admin"}
                    </span>
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  </div>
                  <p className="text-[11px] font-mono text-slate-700 dark:text-slate-200 break-all" dir="ltr">
                    {order.slug}.{ROOT_DOMAIN}/admin
                  </p>
                </a>

                <a
                  href={`https://market-${order.slug}.${ROOT_DOMAIN}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-2xl border border-indigo-500/40 bg-indigo-50/60 dark:bg-indigo-950/30 p-3.5 hover:border-indigo-600 transition space-y-1"
                >
                  <div className="flex items-center justify-between gap-2 text-indigo-800 dark:text-indigo-300 font-black text-xs">
                    <span className="inline-flex items-center gap-1.5">
                      <Store className="w-4 h-4" aria-hidden="true" />
                      {isAr ? "المتجر الإلكتروني" : "Public Storefront"}
                    </span>
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  </div>
                  <p className="text-[11px] font-mono text-slate-700 dark:text-slate-200 break-all" dir="ltr">
                    market-{order.slug}.{ROOT_DOMAIN}
                  </p>
                </a>

                <div className="rounded-2xl border border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/50 p-3.5 space-y-1">
                  <div className="text-slate-600 dark:text-slate-300 font-black text-xs">
                    {isAr ? "مرجع الطلب" : "Order Reference ID"}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <Bdi mono className="text-[11px] font-bold text-slate-900 dark:text-white break-all">{order.id}</Bdi>
                    <CopyButton value={order.id} label={copyLabel} copiedLabel={copiedLabel} />
                  </div>
                </div>
              </div>

              <div className="text-sm">
                {order.receiptNo && (
                  <>
                    {isAr ? "الإيصال" : "Receipt"}: <Bdi mono>{order.receiptNo}</Bdi>
                    {" • "}
                  </>
                )}
                <a className="underline font-bold" href={`https://${order.slug}.${ROOT_DOMAIN}`}>
                  <Bdi mono>{order.slug}.{ROOT_DOMAIN}</Bdi>
                </a>
              </div>
              <label htmlFor={`${uid}-key`} className={labelCls}>UASKEY</label>
              <textarea id={`${uid}-key`} name="uaskey" dir="ltr" readOnly rows={3} className={`${inputCls} font-mono text-xs`} value={uaskey} />
              <div className="flex flex-wrap gap-3">
                <CopyButton value={uaskey} label={isAr ? "نسخ المفتاح" : "Copy key"} copiedLabel={copiedLabel} />
                <a href={api(`/api/public/subscriptions/${order.id}/delivery?token=${token}&type=uas`)} className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 text-white px-4 py-2 text-sm font-black min-h-11" aria-label={isAr ? "تنزيل ملف الترخيص uas" : "Download .uas license file"}>
                  <Download className="w-4 h-4" aria-hidden="true" />
                  {isAr ? "تنزيل ملف .uas" : "Download .uas"}
                </a>
                <a href={api(`/api/public/subscriptions/${order.id}/delivery?token=${token}&type=txt`)} className="inline-flex items-center gap-2 rounded-xl border border-slate-400 dark:border-slate-600 px-4 py-2 text-sm font-bold min-h-11" aria-label={isAr ? "تنزيل إيصال وبيانات الدخول" : "Download receipt and credentials"}>
                  <Download className="w-4 h-4" aria-hidden="true" />
                  {isAr ? "الإيصال وبيانات الدخول" : "Receipt & credentials"}
                </a>
              </div>
            </div>
          )}

          {(order.status === "REJECTED" || order.status === "FAILED") && (
            <p role="alert" className="text-sm font-bold text-rose-700 dark:text-rose-400">
              {isAr ? "تعذر اعتماد الدفع. يرجى التواصل مع الدعم." : "Payment could not be confirmed. Please contact support."}
            </p>
          )}
          {error && <p role="alert" className="text-sm font-bold text-rose-700 dark:text-rose-400">{error}</p>}
          <div className="pt-2 border-t border-slate-200 dark:border-slate-700">
            <button
              type="button"
              onClick={handleResetOrder}
              className="rounded-xl border border-slate-300 dark:border-slate-600 px-4 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 min-h-10"
            >
              {isAr ? "تسجيل منشأة أخرى" : "Register another organization"}
            </button>
          </div>
        </div>
        );
      })()}
    </section>
  );
}
