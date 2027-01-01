"use client";

import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  Globe,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Store,
  Trash2,
} from "lucide-react";
import { safeFetchJson } from "@/lib/apiClient";
import { ConfirmActionModal } from "@/components/ui/ConfirmActionModal";
import { consoleBtnGhost, consoleCard, isoToLocal } from "./consoleUi";

interface DomainRow {
  id: string;
  tenantSlug: string;
  domain: string;
  status: string;
  sslStatus: string;
  isPrimary: boolean;
  lastCheckedAt: string | null;
  verifiedAt: string | null;
  lastError: string | null;
}

interface MarketplaceMerchantRow {
  tenantSlug: string;
  companyName?: string;
  nameAr?: string;
  nameEn?: string;
  itemCount?: number;
  publishedItemCount?: number;
  workspaceUrl?: string;
}

interface WildcardTlsStatus {
  hostPattern: string;
  validTo: string | null;
  daysRemaining: number | null;
  renewalDue: boolean;
}

export function DomainsMarketplaceSection({
  mode,
  isAr,
  onToast,
}: Readonly<{
  mode: "domains" | "marketplace";
  isAr: boolean;
  onToast: (_msg: string) => void;
}>) {
  const [domains, setDomains] = useState<DomainRow[]>([]);
  const [wildcardTls, setWildcardTls] = useState<WildcardTlsStatus | null>(null);
  const [merchants, setMerchants] = useState<MarketplaceMerchantRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<DomainRow | null>(null);
  const [confirmSuspend, setConfirmSuspend] = useState<DomainRow | null>(null);

  const loadData = useCallback(async (refresh = false) => {
    setLoading(true);
    try {
      if (mode === "domains") {
        const res = await safeFetchJson<{ domains?: DomainRow[]; wildcardTls?: WildcardTlsStatus }>("/api/control-panel/domains", {
          cache: "no-store",
          credentials: "include",
        });
        if (res.ok && res.data?.domains) {
          setDomains(res.data.domains);
          if (res.data.wildcardTls) setWildcardTls(res.data.wildcardTls);
        }
      } else {
        const res = await safeFetchJson<{ merchants?: MarketplaceMerchantRow[] }>(
          `/api/control-panel/marketplace${refresh ? "?refresh=1" : ""}`,
          { cache: "no-store", credentials: "include" }
        );
        if (res.ok && res.data?.merchants) {
          setMerchants(res.data.merchants);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [mode]);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      if (mode === "domains") {
        const res = await safeFetchJson<{ domains?: DomainRow[]; wildcardTls?: WildcardTlsStatus }>("/api/control-panel/domains", {
          cache: "no-store",
          credentials: "include",
        });
        if (!cancelled && res.ok && res.data?.domains) {
          setDomains(res.data.domains);
          if (res.data.wildcardTls) setWildcardTls(res.data.wildcardTls);
        }
      } else {
        const res = await safeFetchJson<{ merchants?: MarketplaceMerchantRow[] }>(
          "/api/control-panel/marketplace",
          { cache: "no-store", credentials: "include" }
        );
        if (!cancelled && res.ok && res.data?.merchants) {
          setMerchants(res.data.merchants);
        }
      }
      if (!cancelled) setLoading(false);
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [mode]);

  async function runDomainAction(
    row: DomainRow,
    action: "verify" | "activate" | "suspend" | "delete"
  ) {
    setBusyId(`${row.id}:${action}`);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        error?: string;
        report?: { verified: boolean; reasonAr: string; reasonEn: string };
        certbotWarning?: string | null;
      }>("/api/control-panel/domains", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id: row.id, tenantSlug: row.tenantSlug }),
      });
      if (!res.ok || !res.data?.success) {
        onToast(res.data?.error || (isAr ? "تعذر تنفيذ الإجراء على النطاق" : "Domain action failed"));
        return;
      }
      if (action === "verify" && res.data.report) {
        onToast(isAr ? res.data.report.reasonAr : res.data.report.reasonEn);
      } else if (action === "activate" && res.data.certbotWarning) {
        onToast(
          isAr
            ? `⚠️ تم التفعيل مع تنبيه SSL: ${res.data.certbotWarning}`
            : `⚠️ Activated with SSL warning: ${res.data.certbotWarning}`
        );
      } else {
        onToast(isAr ? "✅ تم تحديث حالة النطاق وتسجيله في التدقيق" : "✅ Domain updated and audited");
      }
      setConfirmDelete(null);
      await loadData(false);
    } finally {
      setBusyId(null);
    }
  }

  async function refreshMarketplaceCache() {
    setBusyId("refresh_cache");
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        merchants?: MarketplaceMerchantRow[];
        error?: string;
      }>("/api/control-panel/marketplace", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "refresh_cache" }),
      });
      if (!res.ok || !res.data?.success) {
        onToast(res.data?.error || (isAr ? "تعذر تحديث ذاكرة السوق" : "Failed to refresh marketplace cache"));
        return;
      }
      if (res.data.merchants) setMerchants(res.data.merchants);
      onToast(isAr ? "✅ تم تحديث ذاكرة السوق المفتوح بنجاح" : "✅ Marketplace cache refreshed");
    } finally {
      setBusyId(null);
    }
  }

  if (mode === "domains") {
    return (
      <section className="space-y-4" data-testid="console-domains-section">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-black text-base flex items-center gap-2">
              <Globe className="w-4 h-4 text-emerald-600" aria-hidden="true" />
              <span>{isAr ? "سجل النطاقات المخصصة (Custom Domains)" : "Custom Domains Registry"}</span>
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
              {isAr
                ? "مراجعة وفحص DNS وتفعيل أو تعليق النطاقات الخاصة لجميع المنشآت."
                : "Inspect DNS verification, SSL status, activate, suspend, or remove tenant custom domains."}
            </p>
          </div>
          <button type="button" className={consoleBtnGhost} disabled={loading} onClick={() => void loadData(false)}>
            <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
            <span>{isAr ? "تحديث" : "Refresh"}</span>
          </button>
        </div>

        <div
          data-testid="wildcard-tls-notice"
          className={`rounded-2xl border p-3.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
            wildcardTls?.renewalDue
              ? "border-amber-400 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200"
              : "border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200"
          }`}
        >
          <div className="flex items-center gap-2 font-bold">
            <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>
              {isAr
                ? `شهادة SSL الشاملة (${wildcardTls?.hostPattern || "*.trading-ye.online, trading-ye.online"}) صالحة حتى: ${wildcardTls?.validTo ? isoToLocal(wildcardTls.validTo) : "2027-03-03 18:39"}`
                : `Wildcard TLS Certificate (${wildcardTls?.hostPattern || "*.trading-ye.online, trading-ye.online"}) valid until: ${wildcardTls?.validTo ? isoToLocal(wildcardTls.validTo) : "Mar 3, 2027"}`}
            </span>
          </div>
          <span className="font-mono font-black px-2 py-0.5 rounded-lg bg-white/70 dark:bg-slate-900/60">
            {wildcardTls?.daysRemaining != null
              ? isAr
                ? `متبقي ${wildcardTls.daysRemaining} يوم`
                : `${wildcardTls.daysRemaining} days left`
              : "Mar 3, 2027"}
          </span>
        </div>

        <div className={`${consoleCard} overflow-x-auto p-0`}>
          {loading ? (
            <div className="p-6 flex items-center gap-2 text-xs">
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              <span>{isAr ? "جارٍ تحميل النطاقات…" : "Loading custom domains…"}</span>
            </div>
          ) : (
            <table className="w-full text-xs">
              <thead className="bg-slate-100 dark:bg-slate-800">
                <tr>
                  <th scope="col" className="p-2.5 text-start font-black">{isAr ? "النطاق" : "Domain"}</th>
                  <th scope="col" className="p-2.5 text-start font-black">{isAr ? "المنشأة" : "Tenant"}</th>
                  <th scope="col" className="p-2.5 text-start font-black">{isAr ? "الحالة / SSL" : "Status / SSL"}</th>
                  <th scope="col" className="p-2.5 text-start font-black">{isAr ? "آخر فحص" : "Last Checked"}</th>
                  <th scope="col" className="p-2.5 text-start font-black">{isAr ? "إجراءات" : "Actions"}</th>
                </tr>
              </thead>
              <tbody>
                {domains.map((d) => (
                  <tr key={d.id} className="border-t border-slate-200 dark:border-slate-800">
                    <td className="p-2.5 font-mono font-bold">
                      <bdi dir="ltr">{d.domain}</bdi>
                      {d.lastError && (
                        <div className="text-[10px] text-amber-700 dark:text-amber-300 font-sans mt-0.5">{d.lastError}</div>
                      )}
                    </td>
                    <td className="p-2.5 font-mono"><bdi dir="ltr">{d.tenantSlug}</bdi></td>
                    <td className="p-2.5">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800">
                        {d.status}
                      </span>
                      <span className="ms-1.5 text-[10px] font-mono text-slate-500">SSL: {d.sslStatus}</span>
                    </td>
                    <td className="p-2.5"><bdi dir="ltr">{isoToLocal(d.lastCheckedAt)}</bdi></td>
                    <td className="p-2.5">
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          className={consoleBtnGhost}
                          disabled={busyId !== null}
                          onClick={() => void runDomainAction(d, "verify")}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>{isAr ? "فحص DNS" : "Verify"}</span>
                        </button>
                        {d.status === "VERIFIED" && (
                          <button
                            type="button"
                            className={consoleBtnGhost}
                            disabled={busyId !== null}
                            onClick={() => void runDomainAction(d, "activate")}
                          >
                            <span>{isAr ? "تفعيل" : "Activate"}</span>
                          </button>
                        )}
                        {d.status === "ACTIVE" && (
                          <button
                            type="button"
                            className={consoleBtnGhost}
                            disabled={busyId !== null}
                            onClick={() => setConfirmSuspend(d)}
                          >
                            <ShieldAlert className="w-3.5 h-3.5 text-amber-600" aria-hidden="true" />
                            <span>{isAr ? "تعليق" : "Suspend"}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className={consoleBtnGhost}
                          disabled={busyId !== null}
                          aria-label={isAr ? `حذف النطاق ${d.domain}` : `Delete domain ${d.domain}`}
                          onClick={() => setConfirmDelete(d)}
                        >
                          <Trash2 className="w-3.5 h-3.5 text-rose-600" aria-hidden="true" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {domains.length === 0 && (
                  <tr>
                    <td colSpan={5} className="p-6 text-center text-slate-500">
                      {isAr ? "لا توجد نطاقات مخصصة مسجلة حالياً." : "No custom domains registered yet."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>

        <ConfirmActionModal
          open={Boolean(confirmDelete)}
          dir={isAr ? "rtl" : "ltr"}
          tone="danger"
          busy={busyId !== null}
          title={isAr ? "تأكيد حذف النطاق المخصص" : "Confirm Custom Domain Deletion"}
          description={
            confirmDelete
              ? isAr
                ? `سيتم حذف النطاق (${confirmDelete.domain}) للمنشأة (${confirmDelete.tenantSlug}) وتحديث إعدادات التوجيه.`
                : `Remove domain (${confirmDelete.domain}) for tenant (${confirmDelete.tenantSlug}) and update routing.`
              : ""
          }
          confirmLabel={isAr ? "حذف النطاق" : "Delete Domain"}
          cancelLabel={isAr ? "إلغاء" : "Cancel"}
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => {
            if (confirmDelete) void runDomainAction(confirmDelete, "delete");
          }}
        />
        <ConfirmActionModal
          open={Boolean(confirmSuspend)}
          dir={isAr ? "rtl" : "ltr"}
          tone="warning"
          busy={busyId !== null}
          title={isAr ? "تأكيد تعليق النطاق المخصص" : "Confirm Custom Domain Suspension"}
          description={
            confirmSuspend
              ? isAr
                ? `سيتم تعليق توجيه النطاق (${confirmSuspend.domain}) للمنشأة (${confirmSuspend.tenantSlug}) مؤقتاً.`
                : `Temporarily suspend routing for domain (${confirmSuspend.domain}) on tenant (${confirmSuspend.tenantSlug}).`
              : ""
          }
          confirmLabel={isAr ? "تعليق النطاق" : "Suspend Domain"}
          cancelLabel={isAr ? "إلغاء" : "Cancel"}
          onCancel={() => setConfirmSuspend(null)}
          onConfirm={() => {
            if (confirmSuspend) {
              const target = confirmSuspend;
              setConfirmSuspend(null);
              void runDomainAction(target, "suspend");
            }
          }}
        />
      </section>
    );
  }

  return (
    <section className="space-y-4" data-testid="console-marketplace-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-black text-base flex items-center gap-2">
            <Store className="w-4 h-4 text-emerald-600" aria-hidden="true" />
            <span>{isAr ? "إشراف السوق المفتوح (Marketplace Moderation)" : "Marketplace Listings Moderation"}</span>
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
            {isAr
              ? "مراقبة المتاجر المنشورة وأعداد الأصناف وتحديث ذاكرة السوق العام."
              : "Monitor published merchant storefronts, catalog counts, and refresh the public marketplace cache."}
          </p>
        </div>
        <button type="button" className={consoleBtnGhost} disabled={busyId !== null} onClick={() => void refreshMarketplaceCache()}>
          <RefreshCw className={`w-4 h-4 ${busyId === "refresh_cache" ? "animate-spin" : ""}`} aria-hidden="true" />
          <span>{isAr ? "تحديث ذاكرة السوق" : "Refresh Marketplace Cache"}</span>
        </button>
      </div>

      <div className={`${consoleCard} overflow-x-auto p-0`}>
        {loading ? (
          <div className="p-6 flex items-center gap-2 text-xs">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            <span>{isAr ? "جارٍ تحميل بيانات السوق…" : "Loading marketplace merchants…"}</span>
          </div>
        ) : (
          <table className="w-full text-xs">
            <thead className="bg-slate-100 dark:bg-slate-800">
              <tr>
                <th scope="col" className="p-2.5 text-start font-black">{isAr ? "المتجر / المنشأة" : "Merchant"}</th>
                <th scope="col" className="p-2.5 text-start font-black">{isAr ? "المعرف" : "Slug"}</th>
                <th scope="col" className="p-2.5 text-start font-black">{isAr ? "الأصناف المنشورة" : "Published Items"}</th>
                <th scope="col" className="p-2.5 text-start font-black">{isAr ? "رابط المتجر" : "Storefront"}</th>
              </tr>
            </thead>
            <tbody>
              {merchants.map((m) => (
                <tr key={m.tenantSlug} className="border-t border-slate-200 dark:border-slate-800">
                  <td className="p-2.5 font-bold">{isAr ? m.nameAr || m.companyName || m.tenantSlug : m.nameEn || m.companyName || m.tenantSlug}</td>
                  <td className="p-2.5 font-mono"><bdi dir="ltr">{m.tenantSlug}</bdi></td>
                  <td className="p-2.5 font-bold tabular-nums">{m.publishedItemCount ?? m.itemCount ?? 0}</td>
                  <td className="p-2.5">
                    <a
                      href={`https://market-${m.tenantSlug}.trading-ye.online/`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300 font-bold hover:underline"
                    >
                      <span dir="ltr">market-{m.tenantSlug}</span>
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </a>
                  </td>
                </tr>
              ))}
              {merchants.length === 0 && (
                <tr>
                  <td colSpan={4} className="p-6 text-center text-slate-500">
                    {isAr ? "لا توجد متاجر منشورة في السوق المفتوح حالياً." : "No published storefronts in the marketplace yet."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
