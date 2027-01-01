"use client";

import React, { useCallback, useEffect, useId, useState } from "react";
import { useConfirmAction } from "@/components/ui/useConfirmAction";
import { Loader2, Save } from "lucide-react";
import { safeFetchJson } from "@/lib/apiClient";
import { useProcessing } from "@/components/processing/ProcessingOverlayProvider";

type Cur = "YER" | "USD" | "SAR";
const CURS: Cur[] = ["YER", "USD", "SAR"];

interface Plan {
  id: "starter" | "pro" | "enterprise";
  nameAr: string;
  nameEn: string;
  prices: Record<Cur, number>;
  monthlyPrices: Record<Cur, number>;
  validityDays: number;
  monthlyValidityDays: number;
  users: number;
  branches: number;
  active: boolean;
}
interface Method {
  id: string;
  kind: "gateway" | "manual";
  labelAr: string;
  labelEn: string;
  enabled: boolean;
  currencies: Cur[];
  instructionsAr: string;
  instructionsEn: string;
  accounts: { label: string; details: string }[];
}
interface Config {
  rates: Record<Cur, number>;
  plans: Plan[];
  methods: Method[];
}
interface OrderRow {
  id: string;
  status: string;
  plan: string;
  method: string;
  amount: number;
  currency: string;
  billingCycle?: string;
  companyName: string;
  slug: string;
  proof?: { reference: string; payerName: string };
  attachments?: Array<{ id: string; fileName: string; mime: string; size: number }>;
  override?: { reason: string; actorEmail: string };
  licenseId?: string;
  lastError?: string;
}

function newKey(): string {
  const b = new Uint8Array(12);
  globalThis.crypto.getRandomValues(b);
  return `ovr_${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`;
}

function formatMoney(amount: number, currency: string): string {
  const cur = String(currency || "YER").toUpperCase();
  const frac = cur === "YER" ? 0 : 2;
  const n = Number(amount);
  if (!Number.isFinite(n)) return `0 ${cur}`;
  return `${new Intl.NumberFormat("en-US", {
    minimumFractionDigits: frac,
    maximumFractionDigits: frac,
  }).format(n)} ${cur}`;
}

function renderOrderStatusBadge(status: string, isAr: boolean): { label: string; className: string } {
  const s = String(status || "").toUpperCase();
  if (s === "PAID") {
    return {
      label: isAr ? "مدفوع" : "Paid",
      className: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border-emerald-300/60 dark:border-emerald-700/60",
    };
  }
  if (s === "PENDING_VERIFICATION") {
    return {
      label: isAr ? "بانتظار الاعتماد" : "Pending Review",
      className: "bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-300 border-amber-300/60 dark:border-amber-700/60",
    };
  }
  if (s === "REJECTED") {
    return {
      label: isAr ? "مرفوض" : "Rejected",
      className: "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 border-rose-300/60 dark:border-rose-700/60",
    };
  }
  if (s === "PENDING_PAYMENT" || s === "PENDING") {
    return {
      label: isAr ? "بانتظار الدفع" : "Awaiting Payment",
      className: "bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300 border-sky-300/60 dark:border-sky-700/60",
    };
  }
  if (s === "OVERRIDE") {
    return {
      label: isAr ? "تجاوز إداري" : "Admin Override",
      className: "bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300 border-indigo-300/60 dark:border-indigo-700/60",
    };
  }
  return {
    label: status,
    className: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-300/60 dark:border-slate-700/60",
  };
}

const inputCls =
  "w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 text-xs min-h-10";
const labelCls = "block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1";

export interface PlatformBillingParts {
  pricing?: boolean;
  override?: boolean;
  orders?: boolean;
}

/** Inline, authenticated preview of a payment proof (image or PDF) fetched as a blob. */
function ProofPreview({ orderId, att, isAr }: { orderId: string; att: { id: string; fileName: string; mime: string }; isAr: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let revoked: string | null = null;
    let cancelled = false;
    void fetch(`/api/control-panel/payments/${orderId}/attachments/${att.id}`, { credentials: "include" })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error("failed"))))
      .then((blob) => {
        if (cancelled) return;
        revoked = URL.createObjectURL(new Blob([blob], { type: att.mime }));
        setUrl(revoked);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      if (revoked) URL.revokeObjectURL(revoked);
    };
  }, [orderId, att.id, att.mime]);

  if (failed) return <p role="alert" className="text-xs font-bold text-rose-700 dark:text-rose-400">{isAr ? "تعذر تحميل المرفق" : "Could not load attachment"}</p>;
  if (!url) return <p role="status" className="text-xs">{isAr ? "جارٍ تحميل المعاينة…" : "Loading preview…"}</p>;
  return att.mime === "application/pdf" ? (
    <iframe title={`${isAr ? "معاينة" : "Preview"} ${att.fileName}`} src={url} className="w-full h-96 rounded-lg border border-slate-300 bg-white" />
  ) : (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt={`${isAr ? "معاينة" : "Preview"} ${att.fileName}`} className="max-h-96 rounded-lg border border-slate-300 bg-white" />
  );
}

export function PlatformBillingPanel({ isAr, parts }: { isAr: boolean; parts?: PlatformBillingParts }) {
  const show = { pricing: true, override: true, orders: true, ...(parts || {}) };
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [orderFilter, setOrderFilter] = useState<"pending" | "all">(parts && parts.pricing === false ? "pending" : "all");
  const uid = useId();
  const processing = useProcessing();
  const [config, setConfig] = useState<Config | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [saasSummary, setSaasSummary] = useState<{ totalContractBase: number; recognizedBase: number; deferredBalanceBase: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [syncingSaas, setSyncingSaas] = useState(false);
  const { confirmAction, confirmDialog } = useConfirmAction(isAr ? "rtl" : "ltr");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const [ovr, setOvr] = useState({
    plan: "starter",
    companyName: "",
    adminEmail: "",
    preferredSlug: "",
    reason: "",
    validityDays: "",
    users: "",
    branches: "",
  });
  const [ovrKey, setOvrKey] = useState(() => newKey());

  const load = useCallback(async () => {
    setLoadError(null);
    const [cfg, ord, saas] = await Promise.all([
      safeFetchJson<{ config?: Config; error?: string }>("/api/control-panel/pricing", { cache: "no-store", credentials: "include" }),
      safeFetchJson<{ orders?: OrderRow[] }>("/api/control-panel/payments", { cache: "no-store", credentials: "include" }),
      safeFetchJson<{ totals?: { totalContractBase: number; recognizedBase: number; deferredBalanceBase: number } }>("/api/control-panel/saas-revenue", { cache: "no-store", credentials: "include" }),
    ]);
    if (cfg.ok && cfg.data?.config) {
      setConfig(cfg.data.config);
    } else {
      setLoadError(
        cfg.data?.error || (isAr ? "تعذر تحميل إعدادات الأسعار والباقات" : "Failed to load pricing configuration")
      );
    }
    if (ord.ok && ord.data?.orders) setOrders(ord.data.orders);
    if (saas.ok && saas.data?.totals) setSaasSummary(saas.data.totals);
  }, [isAr]);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      safeFetchJson<{ config?: Config; error?: string }>("/api/control-panel/pricing", { cache: "no-store", credentials: "include" }),
      safeFetchJson<{ orders?: OrderRow[] }>("/api/control-panel/payments", { cache: "no-store", credentials: "include" }),
      safeFetchJson<{ totals?: { totalContractBase: number; recognizedBase: number; deferredBalanceBase: number } }>("/api/control-panel/saas-revenue", { cache: "no-store", credentials: "include" }),
    ]).then(([cfg, ord, saas]) => {
      if (cancelled) return;
      if (cfg.ok && cfg.data?.config) {
        setConfig(cfg.data.config);
        setLoadError(null);
      } else {
        setLoadError(
          cfg.data?.error || (isAr ? "تعذر تحميل إعدادات الأسعار والباقات" : "Failed to load pricing configuration")
        );
      }
      if (ord.ok && ord.data?.orders) setOrders(ord.data.orders);
      if (saas.ok && saas.data?.totals) setSaasSummary(saas.data.totals);
    }).catch(() => {
      if (!cancelled) {
        setLoadError(isAr ? "تعذر الاتصال بالخادم لتحميل الأسعار" : "Could not reach server to load pricing");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isAr]);

  async function savePricing() {
    if (!config) return;
    setBusy(true);
    setMsg(null);
    const endOverlay = processing.begin({ ar: "جارٍ حفظ الأسعار…", en: "Saving pricing…" });
    const res = await safeFetchJson<{ error?: string; config?: Config }>("/api/control-panel/pricing", {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config }),
    });
    endOverlay();
    setBusy(false);
    if (res.ok && res.data?.config) {
      setConfig(res.data.config);
      setMsg({ kind: "ok", text: isAr ? "تم حفظ الأسعار وتسجيلها في سجل التدقيق" : "Pricing saved and audited" });
    } else {
      setMsg({ kind: "err", text: res.data?.error || (isAr ? "فشل الحفظ" : "Save failed") });
    }
  }

  async function decide(orderId: string, decision: "approve" | "reject") {
    const confirmed = await confirmAction({
      title:
        decision === "approve"
          ? isAr
            ? "تأكيد اعتماد الدفع وإصدار الترخيص"
            : "Confirm Payment Approval & License Issuance"
          : isAr
            ? "تأكيد رفض طلب الدفع"
            : "Confirm Payment Rejection",
      description:
        decision === "approve"
          ? isAr
            ? `سيتم اعتماد الدفع للطلب (${orderId}) وإصدار الترخيص وترحيل الإيراد المؤجل.`
            : `Approve payment for order (${orderId}), issue license, and post deferred revenue.`
          : isAr
            ? `هل أنت متأكد من رفض طلب الدفع (${orderId})؟`
            : `Are you sure you want to reject payment order (${orderId})?`,
      confirmLabel: decision === "approve" ? (isAr ? "اعتماد وإصدار" : "Approve & Issue") : (isAr ? "رفض الطلب" : "Reject Order"),
      cancelLabel: isAr ? "إلغاء" : "Cancel",
      tone: decision === "approve" ? "warning" : "danger",
    });
    if (!confirmed) return;
    setBusy(true);
    const endOverlay = processing.begin(
      decision === "approve"
        ? { ar: "جارٍ اعتماد الدفع وإصدار الترخيص…", en: "Approving payment & issuing license…" }
        : { ar: "جارٍ تسجيل القرار…", en: "Recording decision…" }
    );
    const res = await safeFetchJson<{ error?: string }>(`/api/control-panel/payments/${orderId}`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision }),
    });
    endOverlay();
    setBusy(false);
    setMsg(
      res.ok
        ? {
            kind: "ok",
            text:
              decision === "approve"
                ? isAr
                  ? "✅ تم اعتماد الدفع وإصدار الترخيص بنجاح"
                  : "✅ Payment approved and license issued"
                : isAr
                  ? "✅ تم رفض طلب الدفع وتسجيله في التدقيق"
                  : "✅ Payment order rejected and audited",
          }
        : {
            kind: "err",
            text:
              res.data?.error ||
              (isAr ? "تعذر تنفيذ القرار على طلب الدفع" : "Failed to update payment order"),
          }
    );
    await load();
  }

  async function submitOverride(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const endOverlay = processing.begin({ ar: "جارٍ التسجيل وإصدار الترخيص بدون دفع…", en: "Registering company workspace & issuing license…" });
    const num = (v: string) => (v.trim() ? Number(v) : undefined);
    const res = await safeFetchJson<{ error?: string }>("/api/control-panel/payments/override", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", "Idempotency-Key": ovrKey },
      body: JSON.stringify({
        plan: ovr.plan,
        companyName: ovr.companyName,
        adminEmail: ovr.adminEmail,
        preferredSlug: ovr.preferredSlug,
        reason: ovr.reason,
        validityDays: num(ovr.validityDays),
        users: num(ovr.users),
        branches: num(ovr.branches),
      }),
    });
    endOverlay();
    setBusy(false);
    if (res.ok) {
      setMsg({ kind: "ok", text: isAr ? "تم التسجيل وإصدار الترخيص بدون دفع" : "Company workspace registered and license issued without payment" });
      setOvrKey(newKey());
      setOvr({ ...ovr, companyName: "", adminEmail: "", preferredSlug: "", reason: "" });
      await load();
    } else {
      setMsg({ kind: "err", text: res.data?.error || (isAr ? "فشل التسجيل" : "Override failed") });
    }
  }

  function patchPlan(id: Plan["id"], patch: Partial<Plan>) {
    setConfig((c) => (c ? { ...c, plans: c.plans.map((p) => (p.id === id ? { ...p, ...patch } : p)) } : c));
  }
  function patchMethod(id: string, patch: Partial<Method>) {
    setConfig((c) => (c ? { ...c, methods: c.methods.map((m) => (m.id === id ? { ...m, ...patch } : m)) } : c));
  }

  if (!config) {
    if (loadError) {
      return (
        <div className="rounded-2xl border border-rose-300 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/30 p-5 space-y-3 text-xs" role="alert" dir={isAr ? "rtl" : "ltr"}>
          <p className="font-black text-rose-700 dark:text-rose-300">{loadError}</p>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold px-4 py-2 min-h-9"
          >
            {isAr ? "إعادة المحاولة" : "Retry"}
          </button>
        </div>
      );
    }
    return (
      <div className="p-6 text-sm flex items-center gap-2" role="status">
        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
        {isAr ? "جارٍ التحميل…" : "Loading…"}
      </div>
    );
  }

  const filteredOrders = orders.filter(
    (o) => orderFilter === "all" || o.status === "PENDING_VERIFICATION" || (o.status === "PAID" && o.lastError)
  );

  return (
    <div className="space-y-8" dir={isAr ? "rtl" : "ltr"} data-testid="platform-billing-panel">
      {msg && (
        <p role={msg.kind === "err" ? "alert" : "status"} className={`text-xs font-bold ${msg.kind === "err" ? "text-rose-600" : "text-emerald-600"}`}>
          {msg.text}
        </p>
      )}

      {show.pricing && (
        <section aria-labelledby={`${uid}-pricing`} className="card-surface rounded-2xl p-4 space-y-4 border border-slate-200 dark:border-slate-800">
          <h3 id={`${uid}-pricing`} className="font-black text-sm">{isAr ? "الباقات والأسعار وأسعار الصرف" : "Plans, prices & exchange rates"}</h3>

          <div className="grid grid-cols-3 gap-3 max-w-xl">
            {CURS.map((c) => (
              <div key={c}>
                <label htmlFor={`${uid}-rate-${c}`} className={labelCls}>
                  {isAr ? `${c} لكل 1 USD` : `${c} per 1 USD`}
                </label>
                <input
                  id={`${uid}-rate-${c}`}
                  name={`rate-${c}`}
                  dir="ltr"
                  type="number"
                  min="0"
                  step="any"
                  disabled={c === "USD"}
                  className={inputCls}
                  value={config.rates[c]}
                  onChange={(e) => setConfig({ ...config, rates: { ...config.rates, [c]: Number(e.target.value) } })}
                />
              </div>
            ))}
          </div>

          {config.plans.map((p) => (
            <fieldset key={p.id} className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-8 gap-3 border-t border-slate-200 dark:border-slate-800 pt-3">
              <legend className="text-xs font-black px-1">{p.id}</legend>
              {CURS.map((c) => (
                <div key={`m-${c}`}>
                  <label htmlFor={`${uid}-${p.id}-m-${c}`} className={labelCls}>{isAr ? `${c} شهري` : `${c} monthly`}</label>
                  <input
                    id={`${uid}-${p.id}-m-${c}`}
                    name={`${p.id}-monthly-price-${c}`}
                    dir="ltr"
                    type="number"
                    min="0"
                    step="any"
                    className={inputCls}
                    value={p.monthlyPrices?.[c] ?? 0}
                    onChange={(e) => patchPlan(p.id, { monthlyPrices: { ...p.monthlyPrices, [c]: Number(e.target.value) } })}
                  />
                </div>
              ))}
              <div>
                <label htmlFor={`${uid}-${p.id}-mdays`} className={labelCls}>{isAr ? "صلاحية الشهري (يوم)" : "Monthly validity (days)"}</label>
                <input id={`${uid}-${p.id}-mdays`} name={`${p.id}-monthly-days`} dir="ltr" type="number" min="1" className={inputCls} value={p.monthlyValidityDays ?? 30} onChange={(e) => patchPlan(p.id, { monthlyValidityDays: Number(e.target.value) })} />
              </div>
              {CURS.map((c) => (
                <div key={c}>
                  <label htmlFor={`${uid}-${p.id}-${c}`} className={labelCls}>{isAr ? `${c} سنوي` : `${c} annual`}</label>
                  <input
                    id={`${uid}-${p.id}-${c}`}
                    name={`${p.id}-price-${c}`}
                    dir="ltr"
                    type="number"
                    min="0"
                    step="any"
                    className={inputCls}
                    value={p.prices[c]}
                    onChange={(e) => patchPlan(p.id, { prices: { ...p.prices, [c]: Number(e.target.value) } })}
                  />
                </div>
              ))}
              <div>
                <label htmlFor={`${uid}-${p.id}-days`} className={labelCls}>{isAr ? "صلاحية السنوي (يوم)" : "Annual validity (days)"}</label>
                <input id={`${uid}-${p.id}-days`} name={`${p.id}-days`} dir="ltr" type="number" min="1" className={inputCls} value={p.validityDays} onChange={(e) => patchPlan(p.id, { validityDays: Number(e.target.value) })} />
              </div>
              <div>
                <label htmlFor={`${uid}-${p.id}-users`} className={labelCls}>{isAr ? "المستخدمون" : "Users"}</label>
                <input id={`${uid}-${p.id}-users`} name={`${p.id}-users`} dir="ltr" type="number" min="1" className={inputCls} value={p.users} onChange={(e) => patchPlan(p.id, { users: Number(e.target.value) })} />
              </div>
              <div>
                <label htmlFor={`${uid}-${p.id}-br`} className={labelCls}>{isAr ? "الفروع" : "Branches"}</label>
                <input id={`${uid}-${p.id}-br`} name={`${p.id}-branches`} dir="ltr" type="number" min="1" className={inputCls} value={p.branches} onChange={(e) => patchPlan(p.id, { branches: Number(e.target.value) })} />
              </div>
              <div className="flex items-end">
                <label htmlFor={`${uid}-${p.id}-active`} className="flex items-center gap-2 text-xs font-bold min-h-10">
                  <input id={`${uid}-${p.id}-active`} name={`${p.id}-active`} type="checkbox" checked={p.active} onChange={(e) => patchPlan(p.id, { active: e.target.checked })} />
                  {isAr ? "مفعّلة" : "Active"}
                </label>
              </div>
            </fieldset>
          ))}

          <h4 className="font-black text-xs pt-2">{isAr ? "طرق الدفع (محافظ / بنوك / بطاقات)" : "Payment methods (wallets / banks / cards)"}</h4>
          {config.methods.map((m) => (
            <fieldset key={m.id} className="space-y-2 border-t border-slate-200 dark:border-slate-800 pt-3">
              <legend className="text-xs font-black px-1">{isAr ? m.labelAr : m.labelEn}</legend>
              <div className="flex flex-wrap gap-4 items-center">
                <label htmlFor={`${uid}-${m.id}-en`} className="flex items-center gap-2 text-xs font-bold min-h-10">
                  <input id={`${uid}-${m.id}-en`} name={`${m.id}-enabled`} type="checkbox" checked={m.enabled} onChange={(e) => patchMethod(m.id, { enabled: e.target.checked })} />
                  {isAr ? "مفعّلة" : "Enabled"}
                </label>
                {CURS.map((c) => (
                  <label key={c} htmlFor={`${uid}-${m.id}-cur-${c}`} className="flex items-center gap-1.5 text-xs min-h-10">
                    <input
                      id={`${uid}-${m.id}-cur-${c}`}
                      name={`${m.id}-currency-${c}`}
                      type="checkbox"
                      checked={m.currencies.includes(c)}
                      onChange={(e) =>
                        patchMethod(m.id, {
                          currencies: e.target.checked ? Array.from(new Set([...m.currencies, c])) : m.currencies.filter((x) => x !== c),
                        })
                      }
                    />
                    {c}
                  </label>
                ))}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label htmlFor={`${uid}-${m.id}-ar`} className={labelCls}>{isAr ? "التعليمات (عربي)" : "Instructions (Arabic)"}</label>
                  <textarea id={`${uid}-${m.id}-ar`} name={`${m.id}-instructions-ar`} dir="rtl" rows={2} className={inputCls} value={m.instructionsAr} onChange={(e) => patchMethod(m.id, { instructionsAr: e.target.value })} />
                </div>
                <div>
                  <label htmlFor={`${uid}-${m.id}-enx`} className={labelCls}>{isAr ? "التعليمات (إنجليزي)" : "Instructions (English)"}</label>
                  <textarea id={`${uid}-${m.id}-enx`} name={`${m.id}-instructions-en`} dir="ltr" rows={2} className={inputCls} value={m.instructionsEn} onChange={(e) => patchMethod(m.id, { instructionsEn: e.target.value })} />
                </div>
              </div>
              {m.kind === "manual" && (
                <div className="space-y-2">
                  {m.accounts.map((a, i) => (
                    <div key={i} className="grid grid-cols-1 md:grid-cols-3 gap-2">
                      <div>
                        <label htmlFor={`${uid}-${m.id}-al-${i}`} className={labelCls}>{isAr ? "اسم الحساب / المحفظة" : "Account / wallet name"}</label>
                        <input id={`${uid}-${m.id}-al-${i}`} name={`${m.id}-account-label-${i}`} className={inputCls} value={a.label} onChange={(e) => patchMethod(m.id, { accounts: m.accounts.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
                      </div>
                      <div className="md:col-span-2">
                        <label htmlFor={`${uid}-${m.id}-ad-${i}`} className={labelCls}>{isAr ? "التفاصيل" : "Details"}</label>
                        <input id={`${uid}-${m.id}-ad-${i}`} name={`${m.id}-account-details-${i}`} dir="ltr" className={inputCls} value={a.details} onChange={(e) => patchMethod(m.id, { accounts: m.accounts.map((x, j) => (j === i ? { ...x, details: e.target.value } : x)) })} />
                      </div>
                    </div>
                  ))}
                  <button type="button" aria-label={isAr ? "إضافة حساب" : "Add account"} className="text-xs font-bold underline min-h-10" onClick={() => patchMethod(m.id, { accounts: [...m.accounts, { label: "", details: "" }] })}>
                    {isAr ? "+ إضافة حساب" : "+ Add account"}
                  </button>
                </div>
              )}
            </fieldset>
          ))}

          <button type="button" disabled={busy} onClick={() => void savePricing()} aria-label={isAr ? "حفظ الأسعار" : "Save pricing"} className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 text-white font-black px-5 py-2.5 text-xs min-h-10 disabled:opacity-60">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Save className="w-4 h-4" aria-hidden="true" />}
            {isAr ? "حفظ الأسعار" : "Save pricing"}
          </button>
        </section>
      )}

      {show.override && (
        <section aria-labelledby={`${uid}-ovr`} className="card-surface rounded-2xl p-4 space-y-3 border border-slate-200 dark:border-slate-800">
          <h3 id={`${uid}-ovr`} className="font-black text-sm">{isAr ? "تسجيل منشأة بدون دفع (تجاوز إداري)" : "Register company workspace without payment (admin override)"}</h3>
          <form onSubmit={submitOverride} className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label htmlFor={`${uid}-o-plan`} className={labelCls}>{isAr ? "الباقة" : "Plan"}</label>
              <select id={`${uid}-o-plan`} name="plan" className={inputCls} value={ovr.plan} onChange={(e) => setOvr({ ...ovr, plan: e.target.value })}>
                {config.plans.map((p) => (<option key={p.id} value={p.id}>{p.id}</option>))}
              </select>
            </div>
            <div>
              <label htmlFor={`${uid}-o-co`} className={labelCls}>{isAr ? "اسم المنشأة" : "Company name"}</label>
              <input id={`${uid}-o-co`} name="companyName" required minLength={2} className={inputCls} value={ovr.companyName} onChange={(e) => setOvr({ ...ovr, companyName: e.target.value })} />
            </div>
            <div>
              <label htmlFor={`${uid}-o-em`} className={labelCls}>{isAr ? "بريد المدير" : "Admin email"}</label>
              <input id={`${uid}-o-em`} name="adminEmail" dir="ltr" type="email" required className={inputCls} value={ovr.adminEmail} onChange={(e) => setOvr({ ...ovr, adminEmail: e.target.value })} />
            </div>
            <div>
              <label htmlFor={`${uid}-o-slug`} className={labelCls}>{isAr ? "عنوان مساحة العمل (اختياري)" : "Workspace slug (optional)"}</label>
              <input id={`${uid}-o-slug`} name="preferredSlug" dir="ltr" pattern="[a-z0-9-]{3,32}" className={inputCls} value={ovr.preferredSlug} onChange={(e) => setOvr({ ...ovr, preferredSlug: e.target.value.toLowerCase() })} />
            </div>
            <div>
              <label htmlFor={`${uid}-o-days`} className={labelCls}>{isAr ? "صلاحية مخصصة (يوم)" : "Validity override (days)"}</label>
              <input id={`${uid}-o-days`} name="validityDays" dir="ltr" type="number" min="1" className={inputCls} value={ovr.validityDays} onChange={(e) => setOvr({ ...ovr, validityDays: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor={`${uid}-o-users`} className={labelCls}>{isAr ? "المستخدمون" : "Users"}</label>
                <input id={`${uid}-o-users`} name="users" dir="ltr" type="number" min="1" className={inputCls} value={ovr.users} onChange={(e) => setOvr({ ...ovr, users: e.target.value })} />
              </div>
              <div>
                <label htmlFor={`${uid}-o-br`} className={labelCls}>{isAr ? "الفروع" : "Branches"}</label>
                <input id={`${uid}-o-br`} name="branches" dir="ltr" type="number" min="1" className={inputCls} value={ovr.branches} onChange={(e) => setOvr({ ...ovr, branches: e.target.value })} />
              </div>
            </div>
            <div className="md:col-span-3">
              <label htmlFor={`${uid}-o-reason`} className={labelCls}>{isAr ? "سبب التجاوز (إلزامي للتدقيق)" : "Override reason (required for audit)"}</label>
              <textarea id={`${uid}-o-reason`} name="reason" required minLength={10} maxLength={500} rows={2} className={inputCls} value={ovr.reason} onChange={(e) => setOvr({ ...ovr, reason: e.target.value })} />
            </div>
            <div className="md:col-span-3">
              <button type="submit" disabled={busy} aria-label={isAr ? "تسجيل بدون دفع" : "Register without payment"} className="rounded-xl bg-indigo-600 text-white font-black px-5 py-2.5 text-xs min-h-10 disabled:opacity-60">
                {isAr ? "تسجيل وإصدار الترخيص" : "Register & issue license"}
              </button>
            </div>
          </form>
        </section>
      )}

      {show.orders && (
        <section aria-labelledby={`${uid}-orders`} className="card-surface rounded-2xl p-4 space-y-3 border border-slate-200 dark:border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id={`${uid}-orders`} className="font-black text-sm">{isAr ? "طلبات الاشتراك والمدفوعات" : "Subscription orders & payments"}</h3>
            <div>
              <label htmlFor={`${uid}-ofilter`} className={labelCls}>{isAr ? "عرض" : "Show"}</label>
              <select id={`${uid}-ofilter`} name="orderFilter" className={inputCls} value={orderFilter} onChange={(e) => setOrderFilter(e.target.value === "pending" ? "pending" : "all")}>
                <option value="pending">{isAr ? "بانتظار الاعتماد" : "Awaiting approval"}</option>
                <option value="all">{isAr ? "كل الطلبات" : "All orders"}</option>
              </select>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-start text-slate-500">
                  <th className="p-2 text-start">{isAr ? "الطلب" : "Order"}</th>
                  <th className="p-2 text-start">{isAr ? "المنشأة" : "Company"}</th>
                  <th className="p-2 text-start">{isAr ? "المبلغ" : "Amount"}</th>
                  <th className="p-2 text-start">{isAr ? "الطريقة" : "Method"}</th>
                  <th className="p-2 text-start">{isAr ? "الحالة" : "Status"}</th>
                  <th className="p-2 text-start">{isAr ? "إجراء" : "Action"}</th>
                </tr>
              </thead>
              <tbody>
                {filteredOrders.map((o) => {
                  const statusBadge = renderOrderStatusBadge(o.status, isAr);
                  return (
                  <React.Fragment key={o.id}>
                    <tr className="border-t border-slate-200 dark:border-slate-800">
                      <td className="p-2"><bdi dir="ltr" className="font-mono">{o.id}</bdi></td>
                      <td className="p-2">{o.companyName} <bdi dir="ltr" className="text-slate-400">({o.slug})</bdi></td>
                      <td className="p-2 tabular-nums"><bdi dir="ltr">{formatMoney(o.amount, o.currency)}</bdi> {o.billingCycle === "MONTHLY" ? (isAr ? "(شهري)" : "(monthly)") : ""}</td>
                      <td className="p-2">{o.method}{o.override ? ` — ${o.override.reason}` : o.proof ? ` — ${o.proof.reference}` : ""}
                        {o.attachments?.map((a) => (
                          <button key={a.id} type="button" aria-expanded={previewKey === `${o.id}:${a.id}`} aria-label={`${isAr ? "معاينة المرفق" : "Preview attachment"} ${a.fileName}`} className="ms-2 underline font-bold" onClick={() => setPreviewKey(previewKey === `${o.id}:${a.id}` ? null : `${o.id}:${a.id}`)}>
                            <bdi dir="ltr">{a.fileName}</bdi>
                          </button>
                        ))}
                      </td>
                      <td className="p-2">
                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] font-black whitespace-nowrap ${statusBadge.className}`}>
                          {statusBadge.label}
                        </span>
                      </td>
                      <td className="p-2">
                        {o.status === "PENDING_VERIFICATION" && (
                          <span className="inline-flex gap-2">
                            <button type="button" disabled={busy} aria-label={`${isAr ? "اعتماد" : "Approve"} ${o.id}`} className="rounded-lg bg-emerald-600 text-white px-3 py-1.5 min-h-9 font-bold disabled:opacity-60" onClick={() => void decide(o.id, "approve")}>{isAr ? "اعتماد" : "Approve"}</button>
                            <button type="button" disabled={busy} aria-label={`${isAr ? "رفض" : "Reject"} ${o.id}`} className="rounded-lg bg-rose-600 text-white px-3 py-1.5 min-h-9 font-bold disabled:opacity-60" onClick={() => void decide(o.id, "reject")}>{isAr ? "رفض" : "Reject"}</button>
                          </span>
                        )}
                        {o.status === "PAID" && o.lastError && (
                          <button type="button" disabled={busy} aria-label={`${isAr ? "إعادة الإصدار" : "Retry issuance"} ${o.id}`} className="rounded-lg border px-3 py-1.5 min-h-9 font-bold disabled:opacity-60" onClick={() => void decide(o.id, "approve")}>{isAr ? "إعادة الإصدار" : "Retry issuance"}</button>
                        )}
                      </td>
                    </tr>
                    {o.attachments?.filter((a) => previewKey === `${o.id}:${a.id}`).map((a) => (
                      <tr key={`prev-${a.id}`} className="border-t border-slate-200 dark:border-slate-800">
                        <td colSpan={6} className="p-3 bg-slate-50 dark:bg-slate-950">
                          <ProofPreview orderId={o.id} att={a} isAr={isAr} />
                        </td>
                      </tr>
                    ))}
                  </React.Fragment>
                  );
                })}
                {filteredOrders.length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-4 text-center text-slate-500 dark:text-slate-400">
                      {orderFilter === "pending"
                        ? isAr
                          ? "لا توجد طلبات بانتظار الاعتماد حالياً"
                          : "No orders awaiting approval"
                        : isAr
                          ? "لا توجد طلبات"
                          : "No orders yet"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {show.orders && (
        <section className="glass-card rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-black">
                {isAr ? "إيرادات الاشتراكات السحابية المؤجلة (IFRS 15)" : "SaaS Deferred Revenue Schedule (IFRS 15)"}
              </h3>
              {saasSummary && (
                <p className="text-xs text-slate-500 tabular-nums">
                  {isAr
                    ? `العقود: ${saasSummary.totalContractBase.toLocaleString("en-US")} YER | المحقق: ${saasSummary.recognizedBase.toLocaleString("en-US")} YER | المؤجل (213201): ${saasSummary.deferredBalanceBase.toLocaleString("en-US")} YER`
                    : `Contracts: ${saasSummary.totalContractBase.toLocaleString("en-US")} YER | Recognized: ${saasSummary.recognizedBase.toLocaleString("en-US")} YER | Deferred (213201): ${saasSummary.deferredBalanceBase.toLocaleString("en-US")} YER`}
                </p>
              )}
            </div>
            <button
              type="button"
              disabled={busy || syncingSaas}
              onClick={async () => {
                const confirmed = await confirmAction({
                  title: isAr ? "تأكيد مزامنة وترحيل الإيرادات المؤجلة (IFRS 15)" : "Confirm IFRS 15 Revenue Recognition",
                  description: isAr
                    ? "سيتم مزامنة الطلبات المدفوعة وترحيل قيود الاعتراف بالإيرادات المستحقة إلى دفتر الأستاذ العام."
                    : "Sync paid orders and post due IFRS 15 deferred revenue recognition journal entries.",
                  confirmLabel: isAr ? "مزامنة وترحيل" : "Sync & Recognize",
                  cancelLabel: isAr ? "إلغاء" : "Cancel",
                  tone: "warning",
                });
                if (!confirmed) return;
                setBusy(true);
                setSyncingSaas(true);
                try {
                  const res = await safeFetchJson<{
                    ok?: boolean;
                    success?: boolean;
                    error?: string;
                    totals?: { totalContractBase: number; recognizedBase: number; deferredBalanceBase: number };
                    recognition?: { recognizedCount: number };
                    synced?: { syncedCount?: number; errors?: Array<{ orderId: string; error: string }> };
                  }>("/api/control-panel/saas-revenue", {
                    method: "POST",
                    credentials: "include",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "RECOGNIZE" }),
                  });
                  if (!res.ok) {
                    setMsg({
                      kind: "err",
                      text: res.data?.error || (isAr ? "فشل مزامنة وترحيل الإيرادات المؤجلة" : "Failed to sync SaaS deferred revenue"),
                    });
                    return;
                  }
                  if (res.data?.totals) setSaasSummary(res.data.totals);
                  const syncErrors = res.data?.synced?.errors || [];
                  if (syncErrors.length > 0) {
                    setMsg({
                      kind: "err",
                      text: isAr
                        ? `⚠️ تمت المعالجة مع ${syncErrors.length} أخطاء مزامنة: ${syncErrors.map((e) => `${e.orderId} (${e.error})`).join(", ")}`
                        : `⚠️ Completed with ${syncErrors.length} sync error(s): ${syncErrors.map((e) => `${e.orderId} (${e.error})`).join(", ")}`,
                    });
                  } else {
                    setMsg({
                      kind: "ok",
                      text: isAr
                        ? `✅ تمت مزامنة الفواتير وإثبات ${res.data?.recognition?.recognizedCount ?? 0} قيد إيراد مكتسب (IFRS 15)`
                        : `✅ Synced orders and recognized ${res.data?.recognition?.recognizedCount ?? 0} IFRS 15 revenue entries`,
                    });
                  }
                } catch (err) {
                  setMsg({ kind: "err", text: err instanceof Error ? err.message : "Failed" });
                } finally {
                  setBusy(false);
                  setSyncingSaas(false);
                }
              }}
              className="inline-flex items-center gap-2 rounded-lg accent-bg px-3 py-1.5 text-xs font-bold min-h-9 disabled:opacity-60"
            >
              {syncingSaas && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
              {isAr ? "مزامنة وترحيل الإيراد المكتسب (IFRS 15)" : "Sync & Recognize SaaS Revenue"}
            </button>
          </div>
        </section>
      )}
      {confirmDialog}
    </div>
  );
}
