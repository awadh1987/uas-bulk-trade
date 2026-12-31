"use client";

import React, { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  CheckCircle2,
  ClipboardList,
  ExternalLink,
  LogIn,
  LogOut,
  MessageCircle,
  Minus,
  Plus,
  RefreshCw,
  ShoppingCart,
  Trash2,
  UserCheck,
  UserPlus,
  Wallet,
  X,
} from "lucide-react";
import type { MarketplaceCartItem } from "@/components/landing/OpenMarketplaceHub";
import type { TenantStorefrontBrandingDto } from "@/lib/marketplace/marketplaceService";

interface ClientAccountInfo {
  id: string;
  fullName: string;
  tradeName?: string | null;
  phone: string;
  email?: string | null;
  customerId?: string | null;
  linkedCustomerCode?: string | null;
  status: string;
  creditLimit?: number;
}

interface ClientFinancialSummary {
  creditLimit: number;
  totalInvoiced: number;
  totalPaid: number;
  totalUnpaid: number;
  creditAvailable: number | null;
  currency: string;
}

interface ClientOrderRecord {
  id: string;
  requestNumber: string;
  status: string;
  statusLabelAr?: string;
  totalEstimated: number;
  currency?: string;
  createdAt: string;
  lines?: Array<{
    id: string;
    itemTitle: string;
    requestedQty: number;
    displayUnitLabel?: string;
    unitLabel?: string;
    lineTotal: number;
  }>;
}

export interface TenantStorefrontDrawerProps {
  open: boolean;
  onClose: () => void;
  isAr: boolean;
  tenantSlug: string;
  displayRootDomain: string;
  storefrontBranding?: TenantStorefrontBrandingDto | null;
  cart: MarketplaceCartItem[];
  onUpdateCartQty: (lineKey: string, delta: number) => void;
  onRemoveCartLine: (lineKey: string) => void;
  onClearCart: () => void;
}

const noopSubscribe = () => () => {};

function formatMoney(amount: number, currency: string): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `${safe.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${currency || "YER"}`;
}

function getClientTokenStorageKey(tenantSlug: string): string {
  return `uas_storefront_client_token_${tenantSlug.trim().toLowerCase()}`;
}

function readStoredClientToken(tenantSlug: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(getClientTokenStorageKey(tenantSlug)) || null;
  } catch {
    return null;
  }
}

function writeStoredClientToken(tenantSlug: string, token: string | null): void {
  if (typeof window === "undefined") return;
  try {
    const key = getClientTokenStorageKey(tenantSlug);
    if (token) window.localStorage.setItem(key, token);
    else window.localStorage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

function buildTenantHeaders(tenantSlug: string): Record<string, string> {
  const token = readStoredClientToken(tenantSlug);
  return {
    "x-uas-tenant-id": tenantSlug,
    ...(token ? { "x-uas-client-token": token } : {}),
  };
}

export function TenantStorefrontDrawer({
  open,
  onClose,
  isAr,
  tenantSlug,
  displayRootDomain,
  storefrontBranding = null,
  cart,
  onUpdateCartQty,
  onRemoveCartLine,
  onClearCart,
}: TenantStorefrontDrawerProps) {
  const isHydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const isLocalBrowser =
    isHydrated &&
    typeof window !== "undefined" &&
    (window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1" ||
      /^\d{1,3}(?:\.\d{1,3}){3}$/.test(window.location.hostname));

  const storeName = isAr
    ? storefrontBranding?.nameAr || tenantSlug
    : storefrontBranding?.nameEn || storefrontBranding?.nameAr || tenantSlug;
  const brandColor = storefrontBranding?.brandColor || "#059669";
  const tenantPortalUrl = isLocalBrowser
    ? `/portal?slug=${encodeURIComponent(tenantSlug)}`
    : `https://${tenantSlug}.${displayRootDomain}/portal`;

  const [activeTab, setActiveTab] = useState<"cart" | "orders">("cart");
  const [account, setAccount] = useState<ClientAccountInfo | null>(null);
  const [summary, setSummary] = useState<ClientFinancialSummary | null>(null);
  const [orders, setOrders] = useState<ClientOrderRecord[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);

  // Sign-in / Quick-Register form
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [regFullName, setRegFullName] = useState("");
  const [regTradeName, setRegTradeName] = useState("");
  const [regPhone, setRegPhone] = useState("");
  const [regEmail, setRegEmail] = useState("");
  const [regPassword, setRegPassword] = useState("");
  const [authNotice, setAuthNotice] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");

  // Checkout state
  const [fulfillment, setFulfillment] = useState<"branch_pickup" | "delivery">("branch_pickup");
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [orderNotes, setOrderNotes] = useState("");
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [checkoutError, setCheckoutError] = useState("");
  const [receipt, setReceipt] = useState<{
    requestNumber: string;
    totalEstimated: number;
    currency: string;
  } | null>(null);

  const currency = cart[0]?.currency || summary?.currency || "YER";
  const grandTotal = cart.reduce((s, l) => s + l.unitPrice * l.qty, 0);
  const totalUnits = cart.reduce((s, l) => s + l.qty, 0);

  const refreshClientSession = useCallback(async () => {
    try {
      const meRes = await fetch("/api/client-portal/me", {
        cache: "no-store",
        credentials: "include",
        headers: buildTenantHeaders(tenantSlug),
      });
      if (!meRes.ok) {
        setAccount(null);
        setSummary(null);
        setOrders([]);
        if (meRes.status === 401) {
          writeStoredClientToken(tenantSlug, null);
        }
        return;
      }
      const meData = (await meRes.json()) as {
        success?: boolean;
        account?: ClientAccountInfo;
        summary?: ClientFinancialSummary;
      };
      if (meData?.account) {
        setAccount(meData.account);
        setSummary(meData.summary || null);
      }
    } catch {
      // Ignore network hiccups
    }
  }, [tenantSlug]);

  const refreshClientOrders = useCallback(async () => {
    setOrdersLoading(true);
    try {
      const res = await fetch("/api/client-portal/requests?pageSize=20", {
        cache: "no-store",
        credentials: "include",
        headers: buildTenantHeaders(tenantSlug),
      });
      if (!res.ok) {
        setOrders([]);
        return;
      }
      const data = (await res.json()) as {
        requests?: ClientOrderRecord[];
      };
      setOrders(Array.isArray(data.requests) ? data.requests : []);
    } catch {
      setOrders([]);
    } finally {
      setOrdersLoading(false);
    }
  }, [tenantSlug]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void (async () => {
      if (!active) return;
      await refreshClientSession();
      if (!active) return;
      await refreshClientOrders();
    })();
    return () => {
      active = false;
    };
  }, [open, refreshClientOrders, refreshClientSession]);

  const handleQuickRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError("");
    setAuthNotice("");
    try {
      const res = await fetch("/api/client-portal/register", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "x-uas-tenant-id": tenantSlug,
        },
        body: JSON.stringify({
          fullName: regFullName.trim(),
          tradeName: regTradeName.trim() || undefined,
          phone: regPhone.trim(),
          email: regEmail.trim(),
          password: regPassword,
          preferredPickup: fulfillment === "delivery" ? "delivery" : "branch_pickup",
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        token?: string;
        account?: ClientAccountInfo;
        requiresApproval?: boolean;
        message?: string;
        error?: string;
      };
      if (!res.ok || !data.success) {
        setAuthError(
          data.error || (isAr ? "تعذر إنشاء الحساب الجديد" : "Could not create account")
        );
        return;
      }
      if (data.token && data.account && data.account.status === "ACTIVE") {
        writeStoredClientToken(tenantSlug, data.token);
        setAccount(data.account);
        setRegPassword("");
        setAuthNotice(data.message || (isAr ? "تم إنشاء وتفعيل حسابك بنجاح" : "Account created & activated"));
        await refreshClientSession();
        await refreshClientOrders();
      } else {
        setAuthNotice(
          data.message ||
            (isAr
              ? "تم استلام طلب تسجيلك وهو بانتظار اعتماد المتجر"
              : "Registration received — pending merchant approval")
        );
        setAuthMode("login");
        setIdentifier(regPhone.trim() || regEmail.trim());
      }
    } catch {
      setAuthError(isAr ? "خطأ في الاتصال بالخادم" : "Network error");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError("");
    try {
      const res = await fetch("/api/client-portal/login", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "x-uas-tenant-id": tenantSlug,
        },
        body: JSON.stringify({
          identifier: identifier.trim(),
          password,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        token?: string;
        account?: ClientAccountInfo;
        error?: string;
      };
      if (!res.ok || !data.success || !data.account) {
        setAuthError(
          data.error ||
            (isAr ? "بيانات الدخول غير صحيحة" : "Invalid client portal credentials")
        );
        return;
      }
      if (data.token) {
        writeStoredClientToken(tenantSlug, data.token);
      }
      setAccount(data.account);
      setPassword("");
      await refreshClientSession();
      await refreshClientOrders();
    } catch {
      setAuthError(isAr ? "تعذر الاتصال بالخادم" : "Network error");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    await fetch("/api/client-portal/logout", {
      method: "POST",
      credentials: "include",
      headers: buildTenantHeaders(tenantSlug),
    }).catch(() => null);
    writeStoredClientToken(tenantSlug, null);
    setAccount(null);
    setSummary(null);
    setOrders([]);
  };

  const handlePlaceOrder = async () => {
    if (!account || cart.length === 0) return;
    setCheckoutBusy(true);
    setCheckoutError("");
    setReceipt(null);
    try {
      const pickupLocation =
        fulfillment === "delivery"
          ? deliveryAddress.trim() || (isAr ? "توصيل للعنوان" : "Delivery")
          : isAr
            ? "استلام من الفرع"
            : "Branch Pickup";
      const res = await fetch("/api/client-portal/requests", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...buildTenantHeaders(tenantSlug),
        },
        body: JSON.stringify({
          sectorType: "COMMERCIAL",
          pickupType: fulfillment === "delivery" ? "DELIVERY" : "SELF_PICKUP",
          pickupLocation,
          customPickupLocation:
            fulfillment === "delivery" && deliveryAddress.trim()
              ? deliveryAddress.trim()
              : undefined,
          pickupNotes: orderNotes.trim() || undefined,
          lines: cart.map((l) => ({
            catalogBoardItemId: l.boardItemId || null,
            itemId: l.itemId || null,
            itemTitle: isAr ? l.nameAr : l.nameEn || l.nameAr,
            requestedQty: l.qty,
            unitCode: l.unitCode,
            unitLabel: l.unitLabel,
            unitPrice: l.unitPrice,
          })),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        error?: string;
        request?: {
          requestNumber?: string;
          totalEstimated?: number;
        };
      };
      if (!res.ok || !data.success || !data.request) {
        setCheckoutError(
          data.error ||
            (isAr ? "تعذر إرسال الطلب إلى المتجر" : "Could not submit order")
        );
        return;
      }
      setReceipt({
        requestNumber: data.request.requestNumber || "—",
        totalEstimated: Number(data.request.totalEstimated ?? grandTotal),
        currency,
      });
      onClearCart();
      setOrderNotes("");
      await refreshClientSession();
      await refreshClientOrders();
    } catch {
      setCheckoutError(isAr ? "تعذر الاتصال بالخادم" : "Network error");
    } finally {
      setCheckoutBusy(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex justify-end"
      onClick={onClose}
    >
      <div
        data-testid="tenant-storefront-cart-drawer"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg bg-white dark:bg-slate-950 h-full shadow-2xl border-s border-slate-200 dark:border-slate-800 flex flex-col"
      >
        {/* Single-Store Branded Header */}
        <div
          className="px-5 py-4 border-b border-white/10 text-white flex items-center justify-between gap-2"
          style={{ backgroundColor: brandColor }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <ShoppingCart className="w-5 h-5 shrink-0" />
            <div className="min-w-0">
              <h4 className="font-black text-sm truncate">
                {isAr ? `سلة المشتريات — ${storeName}` : `${storeName} — Shopping Cart`}
              </h4>
              <p className="text-[11px] text-white/85 truncate">
                {account
                  ? `${account.fullName} (${account.linkedCustomerCode || account.phone})`
                  : isAr
                    ? "الطلب المباشر من المتجر"
                    : "Direct ordering from this store"}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {account && (
              <button
                type="button"
                onClick={() => void handleLogout()}
                title={isAr ? "تسجيل الخروج" : "Sign Out"}
                className="p-2 rounded-xl text-white/90 hover:bg-white/20 transition"
              >
                <LogOut className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={isAr ? "إغلاق" : "Close"}
              className="p-2 rounded-xl text-white/90 hover:bg-white/20 transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="px-4 pt-3 pb-2 border-b border-slate-200 dark:border-slate-800 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveTab("cart")}
            className={`flex-1 py-2 px-2.5 rounded-xl text-xs font-black inline-flex items-center justify-center gap-1.5 transition ${
              activeTab === "cart"
                ? "text-white shadow-xs"
                : "bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-300"
            }`}
            style={activeTab === "cart" ? { backgroundColor: brandColor } : undefined}
          >
            <ShoppingCart className="w-3.5 h-3.5" />
            <span>
              {isAr ? "السلة" : "Cart"} ({totalUnits})
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab("orders");
              void refreshClientSession();
              void refreshClientOrders();
            }}
            data-testid="storefront-tab-orders-statement"
            className={`flex-1 py-2 px-2.5 rounded-xl text-xs font-black inline-flex items-center justify-center gap-1.5 transition ${
              activeTab === "orders"
                ? "text-white shadow-xs"
                : "bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-300"
            }`}
            style={activeTab === "orders" ? { backgroundColor: brandColor } : undefined}
          >
            <ClipboardList className="w-3.5 h-3.5" />
            <span>{isAr ? "طلباتي وكشف الحساب" : "My Orders & Statement"}</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Authenticated Customer Account Summary */}
          {account && (
            <div
              data-testid="storefront-client-account-card"
              className="rounded-2xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/70 dark:bg-emerald-950/30 p-3.5 space-y-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <UserCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-black text-slate-900 dark:text-white truncate">
                      {account.fullName}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 truncate">
                      {account.linkedCustomerCode
                        ? `${account.linkedCustomerCode} • ${account.phone}`
                        : account.phone}
                    </div>
                  </div>
                </div>
                <a
                  href={tenantPortalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-800 text-[10px] font-black text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100/60 transition"
                >
                  <ExternalLink className="w-3 h-3" />
                  <span>{isAr ? "بوابة العميل الكاملة" : "Full Client Portal"}</span>
                </a>
              </div>

              {summary && (
                <div className="grid grid-cols-2 gap-2 pt-1 border-t border-emerald-200/70 dark:border-emerald-800/50 text-[11px]">
                  <div className="rounded-xl bg-white/80 dark:bg-slate-900/70 p-2">
                    <div className="text-[10px] font-bold text-slate-500 flex items-center gap-1">
                      <Wallet className="w-3 h-3" />
                      {isAr ? "الرصيد المستحق" : "Current Balance"}
                    </div>
                    <div className="font-black text-slate-900 dark:text-white mt-0.5">
                      {formatMoney(summary.totalUnpaid, summary.currency)}
                    </div>
                  </div>
                  <div className="rounded-xl bg-white/80 dark:bg-slate-900/70 p-2">
                    <div className="text-[10px] font-bold text-slate-500">
                      {isAr ? "السقف الائتماني" : "Credit Limit"}
                    </div>
                    <div className="font-black text-emerald-700 dark:text-emerald-300 mt-0.5">
                      {summary.creditLimit > 0
                        ? formatMoney(summary.creditLimit, summary.currency)
                        : isAr
                          ? "نقدي / غير محدد"
                          : "Cash / Unset"}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {checkoutError && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-bold">
              {checkoutError}
            </div>
          )}

          {/* TAB 1: SINGLE-STORE CART */}
          {activeTab === "cart" && (
            <>
              {receipt && (
                <div
                  data-testid="storefront-order-receipt"
                  className="rounded-2xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 space-y-2.5"
                >
                  <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300 font-black text-xs">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>
                      {isAr
                        ? `تم استلام طلبك بنجاح لدى ${storeName}`
                        : `Your order has been submitted to ${storeName}`}
                    </span>
                  </div>
                  <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-900 flex items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="font-mono font-black">{receipt.requestNumber}</div>
                      <div className="text-[11px] text-slate-500">
                        {formatMoney(receipt.totalEstimated, receipt.currency)}
                      </div>
                    </div>
                    <a
                      href={tenantPortalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-white text-[10px] font-black"
                      style={{ backgroundColor: brandColor }}
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>{isAr ? "متابعة الطلب" : "Track Order"}</span>
                    </a>
                  </div>
                </div>
              )}

              {cart.length === 0 ? (
                <div className="py-12 text-center space-y-2 text-slate-400">
                  <ShoppingCart className="w-10 h-10 mx-auto opacity-50" />
                  <p className="text-xs font-bold">
                    {isAr
                      ? "سلة المشتريات فارغة — أضف أصنافاً من المتجر"
                      : "Your cart is empty — add products from the store"}
                  </p>
                </div>
              ) : (
                <>
                  {/* Flat Single-Store Cart Items */}
                  <div className="rounded-2xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800/80 overflow-hidden">
                    {cart.map((line) => (
                      <div key={line.key} className="p-3 flex items-center justify-between gap-2.5">
                        <div className="min-w-0 flex-1">
                          <div dir="auto" className="font-bold text-xs truncate">
                            {isAr ? line.nameAr : line.nameEn || line.nameAr}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {line.unitLabel} × {formatMoney(line.unitPrice, line.currency)}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => onUpdateCartQty(line.key, -1)}
                            className="w-6 h-6 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center"
                            aria-label="decrease"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <span className="text-xs font-black w-6 text-center">{line.qty}</span>
                          <button
                            type="button"
                            onClick={() => onUpdateCartQty(line.key, 1)}
                            className="w-6 h-6 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center"
                            aria-label="increase"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveCartLine(line.key)}
                            className="w-6 h-6 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 flex items-center justify-center"
                            aria-label="remove"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Fulfillment & Notes */}
                  <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-2.5">
                    <div className="flex items-center gap-2 text-xs font-bold">
                      <button
                        type="button"
                        onClick={() => setFulfillment("branch_pickup")}
                        className={`flex-1 py-1.5 rounded-lg border text-center ${
                          fulfillment === "branch_pickup"
                            ? "border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300"
                            : "border-slate-200 dark:border-slate-700"
                        }`}
                      >
                        {isAr ? "استلام من الفرع" : "Branch Pickup"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setFulfillment("delivery")}
                        className={`flex-1 py-1.5 rounded-lg border text-center ${
                          fulfillment === "delivery"
                            ? "border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300"
                            : "border-slate-200 dark:border-slate-700"
                        }`}
                      >
                        {isAr ? "توصيل للعنوان" : "Delivery"}
                      </button>
                    </div>
                    {fulfillment === "delivery" && (
                      <input
                        type="text"
                        dir="auto"
                        value={deliveryAddress}
                        onChange={(e) => setDeliveryAddress(e.target.value)}
                        placeholder={isAr ? "عنوان التوصيل..." : "Delivery address..."}
                        className="w-full px-3 py-2 rounded-xl text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                      />
                    )}
                    <input
                      type="text"
                      dir="auto"
                      value={orderNotes}
                      onChange={(e) => setOrderNotes(e.target.value)}
                      placeholder={isAr ? "ملاحظات الطلب (اختياري)..." : "Order notes (optional)..."}
                      className="w-full px-3 py-2 rounded-xl text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                    />
                  </div>
                </>
              )}

              {/* Direct Tenant Client Portal Sign-In / Inline Quick Registration Card when unauthenticated */}
              {!account && (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/70 dark:bg-slate-900/50">
                  <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-200/70 dark:bg-slate-800 p-1">
                    <button
                      type="button"
                      onClick={() => {
                        setAuthMode("login");
                        setAuthError("");
                      }}
                      className={`py-1.5 rounded-lg text-[11px] font-black inline-flex items-center justify-center gap-1 transition ${
                        authMode === "login"
                          ? "bg-white dark:bg-slate-950 shadow-xs text-slate-900 dark:text-white"
                          : "text-slate-600 dark:text-slate-300"
                      }`}
                    >
                      <LogIn className="w-3.5 h-3.5" style={{ color: brandColor }} />
                      <span>{isAr ? "دخول العميل" : "Sign In"}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="storefront-quick-register-toggle"
                      onClick={() => {
                        setAuthMode("register");
                        setAuthError("");
                      }}
                      className={`py-1.5 rounded-lg text-[11px] font-black inline-flex items-center justify-center gap-1 transition ${
                        authMode === "register"
                          ? "bg-white dark:bg-slate-950 shadow-xs text-slate-900 dark:text-white"
                          : "text-slate-600 dark:text-slate-300"
                      }`}
                    >
                      <UserPlus className="w-3.5 h-3.5" style={{ color: brandColor }} />
                      <span>{isAr ? "تسجيل سريع" : "Quick Register"}</span>
                    </button>
                  </div>

                  {authNotice && (
                    <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 px-3 py-2 text-[11px] font-bold text-emerald-800 dark:text-emerald-300">
                      {authNotice}
                    </div>
                  )}
                  {authError && (
                    <div className="text-[11px] font-bold text-rose-600">{authError}</div>
                  )}

                  {authMode === "login" ? (
                    <form
                      onSubmit={(e) => void handleLogin(e)}
                      data-testid="storefront-client-login-form"
                      className="space-y-2.5"
                    >
                      <p className="text-[11px] text-slate-500">
                        {isAr
                          ? `استخدم رقم الجوال أو البريد المسجل لدى ${storeName} لإرسال الطلب مباشرة لحسابك.`
                          : `Use your ${storeName} phone or email to place orders directly under your account.`}
                      </p>
                      <input
                        type="text"
                        required
                        value={identifier}
                        onChange={(e) => setIdentifier(e.target.value)}
                        placeholder={isAr ? "رقم الجوال أو البريد الإلكتروني" : "Phone or Email"}
                        className="w-full px-3 py-2 rounded-xl text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                      />
                      <input
                        type="password"
                        required
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder={isAr ? "كلمة المرور" : "Password"}
                        className="w-full px-3 py-2 rounded-xl text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                      />
                      <button
                        type="submit"
                        disabled={authBusy}
                        className="w-full py-2.5 rounded-xl text-white text-xs font-black disabled:opacity-50 transition"
                        style={{ backgroundColor: brandColor }}
                      >
                        {authBusy
                          ? isAr
                            ? "جاري التحقق..."
                            : "Authenticating..."
                          : isAr
                            ? "دخول بحساب العميل"
                            : "Sign In"}
                      </button>
                    </form>
                  ) : (
                    <form
                      onSubmit={(e) => void handleQuickRegister(e)}
                      data-testid="storefront-quick-register-form"
                      className="space-y-2"
                    >
                      <p className="text-[11px] text-slate-500">
                        {isAr
                          ? `أنشئ حساب عميل سريع لدى ${storeName} دون مغادرة المتجر.`
                          : `Create a quick buyer account with ${storeName} without leaving the storefront.`}
                      </p>
                      <input
                        type="text"
                        required
                        minLength={2}
                        value={regFullName}
                        onChange={(e) => setRegFullName(e.target.value)}
                        placeholder={isAr ? "الاسم الكامل *" : "Full name *"}
                        className="w-full px-3 py-2 rounded-xl text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                      />
                      <input
                        type="text"
                        value={regTradeName}
                        onChange={(e) => setRegTradeName(e.target.value)}
                        placeholder={isAr ? "اسم المحل / المنشأة (اختياري)" : "Shop / Business name (optional)"}
                        className="w-full px-3 py-2 rounded-xl text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                      />
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="tel"
                          required
                          dir="ltr"
                          value={regPhone}
                          onChange={(e) => setRegPhone(e.target.value)}
                          placeholder={isAr ? "رقم الجوال / واتساب *" : "Phone / WhatsApp *"}
                          className="w-full px-3 py-2 rounded-xl text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                        />
                        <input
                          type="email"
                          required
                          dir="ltr"
                          value={regEmail}
                          onChange={(e) => setRegEmail(e.target.value)}
                          placeholder={isAr ? "البريد الإلكتروني *" : "Email *"}
                          className="w-full px-3 py-2 rounded-xl text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                        />
                      </div>
                      <input
                        type="password"
                        required
                        minLength={6}
                        value={regPassword}
                        onChange={(e) => setRegPassword(e.target.value)}
                        placeholder={isAr ? "كلمة المرور (6 أحرف فأكثر) *" : "Password (6+ chars) *"}
                        className="w-full px-3 py-2 rounded-xl text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                      />
                      <button
                        type="submit"
                        disabled={authBusy}
                        className="w-full py-2.5 rounded-xl text-white text-xs font-black disabled:opacity-50 transition"
                        style={{ backgroundColor: brandColor }}
                      >
                        {authBusy
                          ? isAr
                            ? "جاري إنشاء الحساب..."
                            : "Creating account..."
                          : isAr
                            ? "إنشاء الحساب والمتابعة"
                            : "Create Account & Continue"}
                      </button>
                    </form>
                  )}

                  <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 pt-1 border-t border-slate-200/70 dark:border-slate-800">
                    <a
                      href={`${tenantPortalUrl}${tenantPortalUrl.includes("?") ? "&" : "?"}tier=wholesale`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] font-black text-indigo-600 dark:text-indigo-400 hover:underline"
                    >
                      {isAr ? "طلبات التوريد والآجل (B2B)" : "B2B Wholesale Portal"}
                    </a>
                  </div>
                </div>
              )}
            </>
          )}

          {/* TAB 2: MY ORDERS & STATEMENT */}
          {activeTab === "orders" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h5 className="font-black text-xs">
                  {isAr ? `طلباتي لدى ${storeName}` : `My Orders with ${storeName}`}
                </h5>
                <button
                  type="button"
                  onClick={() => {
                    void refreshClientSession();
                    void refreshClientOrders();
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-bold"
                  style={{ color: brandColor }}
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>{isAr ? "تحديث" : "Refresh"}</span>
                </button>
              </div>

              {!account ? (
                <div className="p-6 rounded-2xl border border-slate-200 dark:border-slate-800 text-center space-y-2">
                  <p className="text-xs font-bold text-slate-500">
                    {isAr
                      ? `سجل الدخول بحسابك لدى ${storeName} لعرض طلباتك ورصيدك وكشف الحساب.`
                      : `Sign in with your ${storeName} Client Portal account to view orders & balance.`}
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveTab("cart")}
                    className="px-4 py-2 rounded-xl text-white text-xs font-black"
                    style={{ backgroundColor: brandColor }}
                  >
                    {isAr ? "الانتقال لتسجيل الدخول" : "Go to Login"}
                  </button>
                </div>
              ) : ordersLoading ? (
                <div className="p-6 text-center text-xs text-slate-400">
                  {isAr ? "جارٍ تحميل الطلبات..." : "Loading orders..."}
                </div>
              ) : orders.length === 0 ? (
                <div className="p-6 rounded-2xl border border-slate-200 dark:border-slate-800 text-center text-xs font-bold text-slate-500">
                  {isAr ? "لا توجد طلبات مسجلة حتى الآن" : "No orders placed yet"}
                </div>
              ) : (
                <div className="space-y-2">
                  {orders.map((ord) => {
                    const st = String(ord.status || "").toUpperCase();
                    const statusBadge =
                      st === "DELIVERED" || st === "COMPLETED" || st === "HANDED_OVER"
                        ? {
                            label: isAr ? "تم التسليم" : "Delivered",
                            cls: "bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300",
                          }
                        : st === "CONFIRMED" || st === "READY_FOR_PICKUP" || st === "PROCESSING" || st === "DISPATCHED"
                          ? {
                              label: isAr ? "مؤكد / قيد التجهيز" : "Confirmed / Preparing",
                              cls: "bg-sky-100 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300",
                            }
                          : st === "CANCELLED" || st === "REJECTED"
                            ? {
                                label: isAr ? "ملغي" : "Cancelled",
                                cls: "bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300",
                              }
                            : {
                                label: isAr ? "قيد المراجعة" : "Pending Review",
                                cls: "bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300",
                              };
                    const waPhone = (storefrontBranding?.whatsappPhone || "").replace(/[^0-9]/g, "");
                    const waText = isAr
                      ? `مرحباً ${storeName}، أرجو تأكيد الطلب رقم ${ord.requestNumber}\nالحالة الحالية: ${statusBadge.label}\nعدد الأصناف: ${ord.lines?.length || 0}\nالإجمالي التقديري: ${formatMoney(ord.totalEstimated, ord.currency || currency)}`
                      : `Hello ${storeName}, please confirm order ${ord.requestNumber}\nStatus: ${statusBadge.label}\nItems: ${ord.lines?.length || 0}\nEstimated Total: ${formatMoney(ord.totalEstimated, ord.currency || currency)}`;
                    const waHref = waPhone
                      ? `https://wa.me/${waPhone}?text=${encodeURIComponent(waText)}`
                      : `https://wa.me/?text=${encodeURIComponent(waText)}`;
                    return (
                    <div
                      key={ord.id}
                      className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 space-y-1.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-black">{ord.requestNumber}</span>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${statusBadge.cls}`}>
                          {ord.statusLabelAr || statusBadge.label}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-500">
                        <span>
                          {ord.lines?.length || 0} {isAr ? "أصناف" : "items"}
                        </span>
                        <span className="font-black text-emerald-600 dark:text-emerald-400">
                          {formatMoney(ord.totalEstimated, ord.currency || currency)}
                        </span>
                      </div>
                      <div className="pt-1 flex items-center justify-end">
                        <a
                          href={waHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#25D366]/15 hover:bg-[#25D366]/25 text-emerald-800 dark:text-emerald-300 text-[10px] font-black transition"
                        >
                          <MessageCircle className="w-3 h-3 text-[#16a34a]" />
                          <span>{isAr ? "تأكيد عبر واتساب" : "Send via WhatsApp"}</span>
                        </a>
                      </div>
                    </div>
                    );
                  })}
                  <div className="pt-2 text-center">
                    <a
                      href={tenantPortalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-extrabold hover:underline"
                      style={{ color: brandColor }}
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>
                        {isAr ? "عرض كشف الحساب التفصيلي في بوابة العملاء" : "View Full Statement in Client Portal"}
                      </span>
                    </a>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Clean Single-Store Checkout Footer */}
        {activeTab === "cart" && cart.length > 0 && (
          <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3 bg-slate-50/70 dark:bg-slate-900/40">
            <div className="flex items-center justify-between text-sm font-black">
              <span>{isAr ? "إجمالي الطلب:" : "Order Total:"}</span>
              <span style={{ color: brandColor }}>
                {formatMoney(grandTotal, currency)}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClearCart}
                className="px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {isAr ? "إفراغ" : "Clear"}
              </button>
              <button
                type="button"
                disabled={checkoutBusy || !account}
                onClick={() => void handlePlaceOrder()}
                data-testid="storefront-submit-order-btn"
                className="flex-1 px-4 py-2.5 rounded-xl disabled:opacity-45 text-white text-xs font-black transition shadow-sm"
                style={{ backgroundColor: brandColor }}
              >
                {checkoutBusy
                  ? isAr
                    ? "جاري إرسال الطلب..."
                    : "Submitting Order..."
                  : !account
                    ? isAr
                      ? "سجل الدخول أعلاه لإتمام الطلب"
                      : "Sign In Above to Place Order"
                    : isAr
                      ? "إتمام الطلب الآن"
                      : "Place Order Now"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
