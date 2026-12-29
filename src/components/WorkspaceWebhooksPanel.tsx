"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  Edit3,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Webhook,
  X,
} from "lucide-react";

interface WebhookItem {
  id: string;
  workspaceSlug: string;
  name: string;
  description: string;
  url: string;
  events: string[];
  maskedSecret: string;
  plainSecret?: string;
  isEnabled: boolean;
  lastStatusCode: number | null;
  lastLatencyMs: number | null;
  lastError: string;
  lastTriggeredAt: string | null;
}

interface DeliveryItem {
  id: string;
  deliveryId: string;
  webhookId: string;
  eventType: string;
  responseStatus: number | null;
  latencyMs: number | null;
  errorMessage: string;
  attemptCount: number;
  status: string;
  createdAt: string;
}

interface WorkspaceWebhooksPanelProps {
  lang: "ar" | "en";
  readOnly?: boolean;
  onToast: (msg: string) => void;
}

const EVENT_OPTIONS = [
  { id: "order.created", en: "Order Created", ar: "إنشاء طلب" },
  { id: "order.approved", en: "Order Approved", ar: "اعتماد طلب" },
  { id: "invoice.posted", en: "Invoice Posted", ar: "ترحيل فاتورة" },
  { id: "payment.received", en: "Payment Received", ar: "استلام دفعة" },
  { id: "stock.adjusted", en: "Stock Adjusted", ar: "تعديل مخزون" },
  { id: "client.registered", en: "Client Registered", ar: "تسجيل عميل" },
  { id: "domain.linked", en: "Custom Domain Linked", ar: "ربط نطاق مخصص" },
  { id: "domain.verified", en: "Custom Domain Verified", ar: "توثيق نطاق مخصص" },
  { id: "domain.unlinked", en: "Custom Domain Unlinked", ar: "فك ربط نطاق مخصص" },
];

export function WorkspaceWebhooksPanel({ lang, readOnly = false, onToast }: WorkspaceWebhooksPanelProps) {
  const isAr = lang === "ar";
  const [loading, setLoading] = useState(false);
  const [isolationBlocked, setIsolationBlocked] = useState(false);
  const [webhooks, setWebhooks] = useState<WebhookItem[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryItem[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>(["order.created", "invoice.posted"]);
  const [isEnabled, setIsEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [oneTimeSecret, setOneTimeSecret] = useState<{ label: string; secret: string } | null>(null);
  const [rotateConfirm, setRotateConfirm] = useState<WebhookItem | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/workspace/webhooks", { cache: "no-store" });
      if (res.status === 403) {
        setIsolationBlocked(true);
        return;
      }
      setIsolationBlocked(false);
      if (res.ok) {
        const data = (await res.json()) as { webhooks?: WebhookItem[]; deliveries?: DeliveryItem[] };
        setWebhooks(Array.isArray(data.webhooks) ? data.webhooks : []);
        setDeliveries(Array.isArray(data.deliveries) ? data.deliveries : []);
      }
    } catch {
      // non-fatal
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const res = await fetch("/api/workspace/webhooks", { cache: "no-store" });
        if (cancelled) return;
        if (res.status === 403) {
          setIsolationBlocked(true);
          return;
        }
        setIsolationBlocked(false);
        if (res.ok) {
          const data = (await res.json()) as { webhooks?: WebhookItem[]; deliveries?: DeliveryItem[] };
          if (cancelled) return;
          setWebhooks(Array.isArray(data.webhooks) ? data.webhooks : []);
          setDeliveries(Array.isArray(data.deliveries) ? data.deliveries : []);
        }
      } catch {
        // non-fatal
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, []);

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((p) => (p === key ? null : p)), 1800);
  };

  const resetForm = () => {
    setEditingId(null);
    setName("");
    setDescription("");
    setUrl("");
    setEvents(["order.created", "invoice.posted"]);
    setIsEnabled(true);
  };

  const toggleEvent = (ev: string) => {
    setEvents((prev) => (prev.includes(ev) ? prev.filter((x) => x !== ev) : [...prev, ev]));
  };

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim() || readOnly) return;
    setSaving(true);
    try {
      const endpoint = editingId
        ? `/api/workspace/webhooks/${encodeURIComponent(editingId)}`
        : "/api/workspace/webhooks";
      const res = await fetch(endpoint, {
        method: editingId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim(),
          url: url.trim(),
          events,
          isEnabled,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; webhook?: WebhookItem };
      if (!res.ok) {
        onToast(data.error || (isAr ? "تعذر حفظ نقطة الويب هوك" : "Failed to save webhook"));
        return;
      }
      if (!editingId && data.webhook?.plainSecret) {
        setOneTimeSecret({ label: data.webhook.name, secret: data.webhook.plainSecret });
      }
      onToast(
        editingId
          ? isAr
            ? "✅ تم تحديث نقطة الويب هوك بنجاح"
            : "✅ Webhook updated"
          : isAr
          ? "✅ تم إنشاء نقطة الويب هوك وتوليد مفتاح التوقيع HMAC-SHA256"
          : "✅ Webhook created with HMAC-SHA256 signing secret"
      );
      resetForm();
      await loadData();
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(wh: WebhookItem) {
    const res = await fetch(`/api/workspace/webhooks/${encodeURIComponent(wh.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isEnabled: !wh.isEnabled }),
    });
    if (res.ok) {
      onToast(wh.isEnabled ? (isAr ? "تم تعطيل الويب هوك" : "Webhook disabled") : isAr ? "تم تفعيل الويب هوك" : "Webhook enabled");
      await loadData();
    }
  }

  async function handleRotate(wh: WebhookItem) {
    setRotateConfirm(null);
    const res = await fetch(`/api/workspace/webhooks/${encodeURIComponent(wh.id)}/rotate`, { method: "POST" });
    const data = (await res.json().catch(() => ({}))) as { error?: string; webhook?: WebhookItem };
    if (!res.ok) {
      onToast(data.error || "Rotate failed");
      return;
    }
    if (data.webhook?.plainSecret) {
      setOneTimeSecret({ label: wh.name, secret: data.webhook.plainSecret });
    }
    onToast(isAr ? "✅ تم تدوير مفتاح التوقيع بنجاح — انسخه الآن" : "✅ Signing secret rotated — copy it now");
    await loadData();
  }

  async function handleDelete(wh: WebhookItem) {
    const res = await fetch(`/api/workspace/webhooks/${encodeURIComponent(wh.id)}`, { method: "DELETE" });
    if (res.ok) {
      onToast(isAr ? "تم حذف نقطة الويب هوك" : "Webhook deleted");
      if (editingId === wh.id) resetForm();
      await loadData();
    }
  }

  async function handleTest(wh: WebhookItem) {
    setTestingId(wh.id);
    try {
      const res = await fetch(`/api/workspace/webhooks/${encodeURIComponent(wh.id)}/test`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as {
        delivered?: boolean;
        error?: string;
        delivery?: DeliveryItem;
      };
      if (!res.ok) {
        onToast(data.error || "Test failed");
        return;
      }
      onToast(
        data.delivered
          ? isAr
            ? `✅ نجح الاختبار (HTTP ${data.delivery?.responseStatus} · ${data.delivery?.latencyMs}ms)`
            : `✅ Test delivered (HTTP ${data.delivery?.responseStatus} · ${data.delivery?.latencyMs}ms)`
          : isAr
          ? `⚠️ فشل الاختبار: ${data.delivery?.errorMessage || "خطأ"}`
          : `⚠️ Test failed: ${data.delivery?.errorMessage || "Error"}`
      );
      await loadData();
    } finally {
      setTestingId(null);
    }
  }

  async function handleRetry(del: DeliveryItem) {
    setRetryingId(del.id);
    try {
      const res = await fetch(
        `/api/workspace/webhooks/${encodeURIComponent(del.webhookId)}/deliveries/${encodeURIComponent(del.deliveryId)}/retry`,
        { method: "POST" }
      );
      const data = (await res.json().catch(() => ({}))) as { delivered?: boolean; delivery?: DeliveryItem };
      onToast(
        data.delivered
          ? isAr
            ? `✅ نجحت إعادة المحاولة (HTTP ${data.delivery?.responseStatus})`
            : `✅ Retry delivered (HTTP ${data.delivery?.responseStatus})`
          : isAr
          ? `⚠️ فشلت إعادة المحاولة: ${data.delivery?.errorMessage || "خطأ"}`
          : `⚠️ Retry failed: ${data.delivery?.errorMessage || "Error"}`
      );
      await loadData();
    } finally {
      setRetryingId(null);
    }
  }

  return (
    <div
      data-testid="workspace-webhooks-panel"
      dir={isAr ? "rtl" : "ltr"}
      className="card-surface rounded-2xl p-5 space-y-4 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <Webhook className="w-4 h-4 text-emerald-600" />
          <div>
            <h4 className="font-black text-sm">
              {isAr ? "إدارة نقاط الويب هوك لمساحة العمل (HMAC-SHA256)" : "Workspace Webhooks Manager (HMAC-SHA256)"}
            </h4>
            <p className="text-[11px] text-slate-500">
              {isAr
                ? "إرسال أحداث موقّعة بترويسة X-Platform-Signature مع حماية SSRF وتدوير المفاتيح وسجل التسليم."
                : "Send signed events (X-Platform-Signature) with SSRF guardrails, secret rotation, test events, and delivery retry."}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadData()}
          disabled={loading}
          className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 inline-flex items-center gap-1 font-bold"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>{isAr ? "تحديث" : "Refresh"}</span>
        </button>
      </div>

      {isolationBlocked ? (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/30 p-4 flex items-start gap-2.5 text-amber-900 dark:text-amber-200">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          <p dir="auto" style={{ unicodeBidi: "plaintext" }} className="leading-relaxed">
            {isAr
              ? "عزل صارم مفعّل: نقاط الويب هوك ومفاتيح التوقيع محجوبة في نطاق المنصة الافتراضي أو حساب المدير العام، وتُدار حصرياً داخل مساحة عمل المنشأة المعزولة."
              : "Strict isolation enforced: workspace webhooks and signing secrets are restricted to isolated workspace admins and never exposed on the default platform / Super Admin scope."}
          </p>
        </div>
      ) : (
        <>
          {oneTimeSecret && (
            <div className="rounded-xl border-2 border-emerald-400 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-emerald-900 dark:text-emerald-200 flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>
                    {isAr
                      ? `مفتاح HMAC السري (يظهر مرة واحدة) — ${oneTimeSecret.label}`
                      : `One-Time HMAC Signing Secret — ${oneTimeSecret.label}`}
                  </span>
                </span>
                <button type="button" onClick={() => setOneTimeSecret(null)} className="p-1">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <code className="flex-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 font-mono text-[11px] break-all">
                  {oneTimeSecret.secret}
                </code>
                <button
                  type="button"
                  onClick={() => copyText("secret", oneTimeSecret.secret)}
                  className="px-3 py-1.5 rounded-lg bg-emerald-700 text-white font-bold inline-flex items-center gap-1"
                >
                  {copiedKey === "secret" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedKey === "secret" ? (isAr ? "تم النسخ" : "Copied") : isAr ? "نسخ" : "Copy"}</span>
                </button>
              </div>
            </div>
          )}

          {!readOnly && (
            <form onSubmit={handleSave} className="grid grid-cols-1 md:grid-cols-12 gap-3 p-3.5 rounded-xl bg-slate-50/80 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800">
              <div className="md:col-span-4">
                <label htmlFor="fld-workspacewebhookspanel-1" className="block font-bold mb-1">{isAr ? "اسم النقطة" : "Endpoint Name"}</label>
                <input id="fld-workspacewebhookspanel-1" name="fld_workspacewebhookspanel_2" aria-label="حقل إدخال / Input"
                  type="text"
                  dir="auto"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={isAr ? "مثال: ربط ERP الخارجي" : "e.g., External ERP Receiver"}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div className="md:col-span-5">
                <label htmlFor="fld-workspacewebhookspanel-3" className="block font-bold mb-1">{isAr ? "رابط الاستقبال (HTTPS)" : "Target URL (Public HTTPS)"}</label>
                <input id="fld-workspacewebhookspanel-3" name="fld_workspacewebhookspanel_4" aria-label="https://hooks.example.com/trading"
                  type="url"
                  dir="ltr"
                  required
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://hooks.example.com/trading"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </div>
              <div className="md:col-span-3">
                <label htmlFor="fld-workspacewebhookspanel-5" className="block font-bold mb-1">{isAr ? "الوصف" : "Description"}</label>
                <input id="fld-workspacewebhookspanel-5" name="fld_workspacewebhookspanel_6" aria-label="حقل إدخال / Input"
                  type="text"
                  dir="auto"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={isAr ? "اختياري" : "Optional"}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div className="md:col-span-12">
                <div className="font-bold mb-1.5">{isAr ? "الأحداث المشتركة" : "Events"}</div>
                <div className="flex flex-wrap gap-1.5">
                  {EVENT_OPTIONS.map((ev) => {
                    const active = events.includes(ev.id);
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => toggleEvent(ev.id)}
                        className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold ${
                          active
                            ? "border-emerald-600 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200"
                            : "border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"
                        }`}
                      >
                        {isAr ? ev.ar : ev.en}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="md:col-span-12 flex flex-wrap items-center justify-between gap-2 pt-1">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input id="fld-workspacewebhookspanel-7" name="fld_workspacewebhookspanel_8" type="checkbox" checked={isEnabled} onChange={(e) => setIsEnabled(e.target.checked)} />
                  <span>{isAr ? "تفعيل النقطة" : "Enabled"}</span>
                </label>
                <div className="flex items-center gap-2">
                  {editingId && (
                    <button type="button" onClick={resetForm} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold">
                      {isAr ? "إلغاء" : "Cancel"}
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-bold inline-flex items-center gap-1.5 disabled:opacity-60"
                  >
                    {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : editingId ? <ShieldCheck className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                    <span>{editingId ? (isAr ? "حفظ التعديل" : "Update") : isAr ? "إضافة ويب هوك" : "Add Webhook"}</span>
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Endpoints List */}
          <div className="space-y-2.5">
            {webhooks.length === 0 ? (
              <div className="p-4 text-center text-slate-500 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
                {isAr ? "لا توجد نقاط ويب هوك مسجلة لهذه المساحة بعد." : "No webhooks configured for this workspace yet."}
              </div>
            ) : (
              webhooks.map((wh) => (
                <div key={wh.id} className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2 bg-white dark:bg-slate-950/60">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span dir="auto" style={{ unicodeBidi: "plaintext" }} className="font-bold">
                          {wh.name}
                        </span>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${wh.isEnabled ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "bg-slate-200 text-slate-600 dark:bg-slate-800"}`}>
                          {wh.isEnabled ? (isAr ? "نشط" : "Active") : isAr ? "معطّل" : "Disabled"}
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-slate-600 dark:text-slate-300 break-all">{wh.url}</div>
                      {wh.description && <div dir="auto" style={{ unicodeBidi: "plaintext" }} className="text-[11px] text-slate-500">{wh.description}</div>}
                    </div>
                    {!readOnly && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={testingId === wh.id}
                          onClick={() => void handleTest(wh)}
                          className="px-2.5 py-1 rounded-lg bg-emerald-700 text-white font-bold inline-flex items-center gap-1 disabled:opacity-60"
                        >
                          {testingId === wh.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
                          <span>{isAr ? "اختبار" : "Test"}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setRotateConfirm(wh)}
                          className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1"
                        >
                          <KeyRound className="w-3 h-3" />
                          <span>{isAr ? "تدوير" : "Rotate"}</span>
                        </button>
                        <button type="button" onClick={() => void handleToggle(wh)} className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold">
                          {wh.isEnabled ? (isAr ? "تعطيل" : "Disable") : isAr ? "تفعيل" : "Enable"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(wh.id);
                            setName(wh.name);
                            setDescription(wh.description);
                            setUrl(wh.url);
                            setEvents(wh.events);
                            setIsEnabled(wh.isEnabled);
                          }}
                          className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700"
                        >
                          <Edit3 className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(wh)}
                          className="p-1.5 rounded-lg border border-rose-300 dark:border-rose-800 text-rose-600"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 pt-1 border-t border-slate-100 dark:border-slate-800">
                    <span>
                      {isAr ? "المفتاح:" : "Secret:"} <code className="font-mono">{wh.maskedSecret}</code>
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {wh.events.map((ev) => (
                        <span key={ev} className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px]">
                          {ev}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Delivery History */}
          {deliveries.length > 0 && (
            <div className="pt-2 space-y-2">
              <div className="font-bold flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
                <Clock className="w-3.5 h-3.5 text-emerald-600" />
                <span>{isAr ? "سجل التسليمات الأخيرة" : "Recent Delivery History"}</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-[11px]">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <th className="py-1.5 text-start">{isAr ? "الحدث" : "Event"}</th>
                      <th className="py-1.5 text-start">{isAr ? "الحالة" : "HTTP"}</th>
                      <th className="py-1.5 text-start">{isAr ? "الزمن" : "Latency"}</th>
                      <th className="py-1.5 text-start">{isAr ? "الخطأ" : "Last Error"}</th>
                      <th className="py-1.5 text-end">{isAr ? "إعادة" : "Retry"}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {deliveries.slice(0, 10).map((d) => (
                      <tr key={d.id}>
                        <td className="py-1.5 font-mono">{d.eventType}</td>
                        <td className="py-1.5">
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${d.status === "delivered" ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300"}`}>
                            {d.responseStatus ? `HTTP ${d.responseStatus}` : d.status}
                          </span>
                        </td>
                        <td className="py-1.5 font-mono">{d.latencyMs !== null ? `${d.latencyMs}ms` : "—"}</td>
                        <td className="py-1.5 text-rose-600 max-w-[160px] truncate">{d.errorMessage || "—"}</td>
                        <td className="py-1.5 text-end">
                          {!readOnly && (
                            <button
                              type="button"
                              disabled={retryingId === d.id}
                              onClick={() => void handleRetry(d)}
                              className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 inline-flex items-center gap-1 font-bold"
                            >
                              <RotateCcw className={`w-3 h-3 ${retryingId === d.id ? "animate-spin" : ""}`} />
                              <span>{isAr ? "إعادة" : "Retry"}</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {rotateConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 shadow-2xl">
            <div className="flex items-center gap-2 font-bold text-sm">
              <AlertTriangle className="w-4 h-4 text-amber-500" />
              <span>{isAr ? "تأكيد تدوير المفتاح السري" : "Confirm Secret Rotation"}</span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              {isAr
                ? `سيتم إلغاء المفتاح السابق لنقطة "${rotateConfirm.name}" فوراً وتوليد مفتاح HMAC-SHA256 جديد.`
                : `Rotating the signing secret for "${rotateConfirm.name}" immediately invalidates the old secret.`}
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRotateConfirm(null)} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold">
                {isAr ? "إلغاء" : "Cancel"}
              </button>
              <button type="button" onClick={() => void handleRotate(rotateConfirm)} className="px-3 py-1.5 rounded-lg bg-amber-600 text-white font-bold">
                {isAr ? "تأكيد التدوير" : "Rotate Secret"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
