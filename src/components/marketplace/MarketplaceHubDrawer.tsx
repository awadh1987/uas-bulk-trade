"use client";

import { useEffect, useState } from "react";
import {
  Briefcase,
  CheckCircle2,
  ClipboardList,
  ExternalLink,
  LogIn,
  LogOut,
  Minus,
  Plus,
  RefreshCw,
  ShoppingCart,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import type { MarketplaceCartItem } from "@/components/landing/OpenMarketplaceHub";
import type {
  MarketplaceBuyerDto,
  MarketplaceSplitCheckoutOrderReceipt,
} from "@/lib/marketplace/marketplaceClientService";
import type { B2bOutgoingOrderSummary } from "@/lib/marketplace/b2bMarketplaceService";

interface BuyerTenantOrdersGroup {
  tenantSlug: string;
  tenantNameAr: string;
  tenantNameEn: string;
  tenantBrandColor: string;
  tenantUrl: string;
  portalUrl: string;
  membershipStatus: string;
  balanceDue: number;
  creditLimit: number;
  requests: Array<{
    id: string;
    requestNumber: string;
    status: string;
    lifecycleStatus: string;
    totalEstimated: number;
    currency: string;
    createdAt: string;
    lineCount: number;
    lines: Array<{
      id: string;
      itemTitle: string;
      requestedQty: number;
      unitLabel: string;
      lineTotal: number;
    }>;
  }>;
}

export interface MarketplaceHubDrawerProps {
  open: boolean;
  onClose: () => void;
  isAr: boolean;
  initialTab?: "cart" | "orders" | "b2b";
  b2bMode: boolean;
  onToggleB2bMode: (next: boolean) => void;
  b2bBuyerSlug: string | null;
  onB2bBuyerDetected: (slug: string | null) => void;
  cart: MarketplaceCartItem[];
  onUpdateCartQty: (lineKey: string, delta: number) => void;
  onRemoveCartLine: (lineKey: string) => void;
  onClearCart: () => void;
}

function formatMoney(amount: number, currency: string): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `${safe.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${currency || "YER"}`;
}

function makeIdempotencyKey(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function hasErpSessionHint(): boolean {
  if (typeof document === "undefined" || typeof window === "undefined") return false;
  try {
    if (document.cookie.includes("uas_session=") || document.cookie.includes("uas_tenant_id=")) {
      return true;
    }
    return Boolean(
      window.localStorage.getItem("uas_session_token") ||
      window.localStorage.getItem("uas_auth_token") ||
      window.localStorage.getItem("uas_active_user")
    );
  } catch {
    return false;
  }
}

export function MarketplaceHubDrawer({
  open,
  onClose,
  isAr,
  initialTab = "cart",
  b2bMode,
  onToggleB2bMode,
  b2bBuyerSlug,
  onB2bBuyerDetected,
  cart,
  onUpdateCartQty,
  onRemoveCartLine,
  onClearCart,
}: MarketplaceHubDrawerProps) {
  const [activeTab, setActiveTab] = useState<"cart" | "orders" | "b2b">(initialTab);

  // Marketplace buyer auth state
  const [buyer, setBuyer] = useState<MarketplaceBuyerDto | null>(null);
  const [ordersByTenant, setOrdersByTenant] = useState<BuyerTenantOrdersGroup[]>([]);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [authIdentifier, setAuthIdentifier] = useState("");
  const [authFullName, setAuthFullName] = useState("");
  const [authTradeName, setAuthTradeName] = useState("");
  const [authPhone, setAuthPhone] = useState("");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");

  // Checkout state
  const [fulfillment, setFulfillment] = useState<"branch_pickup" | "delivery">("branch_pickup");
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [orderNotes, setOrderNotes] = useState("");
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [checkoutError, setCheckoutError] = useState("");
  const [checkoutReceipts, setCheckoutReceipts] = useState<MarketplaceSplitCheckoutOrderReceipt[]>([]);

  // B2B Buyer Mode state
  const [b2bOrders, setB2bOrders] = useState<B2bOutgoingOrderSummary[]>([]);
  const [b2bBusy, setB2bBusy] = useState(false);
  const [b2bNotice, setB2bNotice] = useState("");

  const refreshBuyerDashboard = async () => {
    try {
      const res = await fetch("/api/marketplace/me", { cache: "no-store" });
      if (!res.ok) {
        setBuyer(null);
        setOrdersByTenant([]);
        return;
      }
      const data = (await res.json()) as {
        buyer?: MarketplaceBuyerDto;
        ordersByTenant?: BuyerTenantOrdersGroup[];
      };
      setBuyer(data.buyer || null);
      setOrdersByTenant(Array.isArray(data.ordersByTenant) ? data.ordersByTenant : []);
    } catch {
      // Ignore network hiccups
    }
  };

  const refreshB2bOrders = async () => {
    try {
      const res = await fetch("/api/marketplace/b2b/orders", { cache: "no-store" });
      if (!res.ok) {
        onB2bBuyerDetected(null);
        setB2bOrders([]);
        return;
      }
      const data = (await res.json()) as {
        buyerTenantSlug?: string;
        orders?: B2bOutgoingOrderSummary[];
      };
      onB2bBuyerDetected(data.buyerTenantSlug || null);
      setB2bOrders(Array.isArray(data.orders) ? data.orders : []);
    } catch {
      onB2bBuyerDetected(null);
    }
  };

  useEffect(() => {
    if (!open) return;
    let active = true;
    Promise.all([
      fetch("/api/marketplace/me", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      hasErpSessionHint()
        ? fetch("/api/marketplace/b2b/orders", { cache: "no-store" })
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null)
        : Promise.resolve(null),
    ]).then(([meData, b2bData]) => {
      if (!active) return;
      if (meData?.buyer) {
        setBuyer(meData.buyer as MarketplaceBuyerDto);
        setOrdersByTenant(Array.isArray(meData.ordersByTenant) ? meData.ordersByTenant : []);
      }
      if (b2bData?.buyerTenantSlug) {
        onB2bBuyerDetected(String(b2bData.buyerTenantSlug));
        setB2bOrders(Array.isArray(b2bData.orders) ? b2bData.orders : []);
      }
    });
    return () => {
      active = false;
    };
  }, [open, onB2bBuyerDetected]);

  // Group cart by merchant
  const groupsMap = new Map<
    string,
    {
      tenantSlug: string;
      tenantNameAr: string;
      tenantNameEn: string;
      tenantBrandColor: string;
      tenantUrl: string;
      currency: string;
      lines: MarketplaceCartItem[];
      subtotal: number;
    }
  >();
  for (const line of cart) {
    const existing = groupsMap.get(line.tenantSlug);
    const total = line.unitPrice * line.qty;
    if (existing) {
      existing.lines.push(line);
      existing.subtotal += total;
    } else {
      groupsMap.set(line.tenantSlug, {
        tenantSlug: line.tenantSlug,
        tenantNameAr: line.tenantNameAr,
        tenantNameEn: line.tenantNameEn,
        tenantBrandColor: line.tenantBrandColor,
        tenantUrl: line.tenantUrl,
        currency: line.currency || "YER",
        lines: [line],
        subtotal: total,
      });
    }
  }
  const cartGroups = Array.from(groupsMap.values());
  const grandTotal = cart.reduce((s, l) => s + l.unitPrice * l.qty, 0);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError("");
    try {
      const endpoint =
        authMode === "login" ? "/api/marketplace/auth/login" : "/api/marketplace/auth/register";
      const payload =
        authMode === "login"
          ? { identifier: authIdentifier, password: authPassword }
          : {
              fullName: authFullName,
              tradeName: authTradeName || undefined,
              phone: authPhone,
              email: authEmail,
              password: authPassword,
            };
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        error?: string;
        buyer?: MarketplaceBuyerDto;
      };
      if (!res.ok || !data.success) {
        setAuthError(data.error || (isAr ? "تعذر إتمام المصادقة" : "Authentication failed"));
        return;
      }
      setBuyer(data.buyer || null);
      setAuthPassword("");
      await refreshBuyerDashboard();
    } catch {
      setAuthError(isAr ? "تعذر الاتصال بالخادم" : "Network error");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    await fetch("/api/marketplace/auth/logout", { method: "POST" }).catch(() => null);
    setBuyer(null);
    setOrdersByTenant([]);
  };

  const handleSplitCheckout = async () => {
    setCheckoutBusy(true);
    setCheckoutError("");
    setCheckoutReceipts([]);
    try {
      const idempotencyKey = makeIdempotencyKey("mkt-chk");
      const res = await fetch("/api/marketplace/checkout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({
          fulfillmentPreference: fulfillment,
          deliveryAddress: deliveryAddress.trim() || null,
          clientNotes: orderNotes.trim() || null,
          lines: cart.map((l) => ({
            tenantSlug: l.tenantSlug,
            itemId: l.itemId,
            boardItemId: l.boardItemId,
            unitCode: l.unitCode,
            quantity: l.qty,
          })),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        error?: string;
        orders?: MarketplaceSplitCheckoutOrderReceipt[];
      };
      if (!res.ok || !data.success) {
        setCheckoutError(data.error || (isAr ? "تعذر إرسال الطلبات" : "Checkout failed"));
        return;
      }
      setCheckoutReceipts(Array.isArray(data.orders) ? data.orders : []);
      onClearCart();
      await refreshBuyerDashboard();
    } catch {
      setCheckoutError(isAr ? "تعذر الاتصال بالخادم" : "Network error");
    } finally {
      setCheckoutBusy(false);
    }
  };

  const handleB2bCheckout = async () => {
    if (!b2bBuyerSlug) return;
    setB2bBusy(true);
    setCheckoutError("");
    setB2bNotice("");
    try {
      const eligibleGroups = cartGroups.filter((g) => g.tenantSlug !== b2bBuyerSlug);
      if (eligibleGroups.length === 0) {
        setCheckoutError(
          isAr
            ? "لا يمكن إرسال أمر شراء B2B لنفس المنشأة — أضف أصنافاً من تاجر آخر"
            : "Add items from another merchant to create a B2B Purchase Order"
        );
        return;
      }
      const createdNums: string[] = [];
      for (const grp of eligibleGroups) {
        const res = await fetch("/api/marketplace/b2b/orders", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Idempotency-Key": makeIdempotencyKey(`b2b-po-${grp.tenantSlug}`),
          },
          body: JSON.stringify({
            sellerTenantSlug: grp.tenantSlug,
            fulfillmentPreference: fulfillment,
            deliveryAddress: deliveryAddress.trim() || null,
            notes: orderNotes.trim() || null,
            lines: grp.lines.map((l) => ({
              itemId: l.itemId,
              boardItemId: l.boardItemId,
              unitCode: l.unitCode,
              quantity: l.qty,
            })),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          success?: boolean;
          error?: string;
          order?: { poNumber: string; sellerRequestNumber: string };
        };
        if (!res.ok || !data.success) {
          setCheckoutError(data.error || (isAr ? "تعذر إنشاء أمر الشراء B2B" : "B2B order failed"));
          return;
        }
        if (data.order) {
          createdNums.push(`${data.order.poNumber} ↔ ${data.order.sellerRequestNumber}`);
        }
      }
      setB2bNotice(
        isAr
          ? `✅ تم إصدار وإرسال أوامر الشراء B2B: ${createdNums.join(" | ")}`
          : `✅ B2B POs sent: ${createdNums.join(" | ")}`
      );
      onClearCart();
      await refreshB2bOrders();
      setActiveTab("b2b");
    } catch {
      setCheckoutError(isAr ? "تعذر الاتصال بالخادم" : "Network error");
    } finally {
      setB2bBusy(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex justify-end"
      onClick={onClose}
    >
      <div
        data-testid="marketplace-cart-drawer"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg bg-white dark:bg-slate-950 h-full shadow-2xl border-s border-slate-200 dark:border-slate-800 flex flex-col"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <ShoppingCart className="w-5 h-5 text-emerald-600 shrink-0" />
            <div className="min-w-0">
              <h4 className="font-black text-sm truncate">
                {isAr ? "مركز السوق الموحد والطلبات" : "Unified Marketplace Hub"}
              </h4>
              <p className="text-[11px] text-slate-500 truncate">
                {buyer
                  ? `${buyer.fullName} (${buyer.phone})`
                  : b2bBuyerSlug
                    ? `${isAr ? "منشأة مشتري B2B:" : "B2B Buyer:"} ${b2bBuyerSlug}`
                    : isAr
                      ? "سلة متعددة التجار وتقسيم تلقائي للطلبات"
                      : "Multi-merchant cart & automatic order splitting"}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {buyer && (
              <button
                type="button"
                onClick={() => void handleLogout()}
                title={isAr ? "تسجيل الخروج" : "Sign Out"}
                className="p-2 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <LogOut className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={isAr ? "إغلاق" : "Close"}
              className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800"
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
                ? "bg-emerald-600 text-white"
                : "bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-300"
            }`}
          >
            <ShoppingCart className="w-3.5 h-3.5" />
            <span>
              {isAr ? "السلة" : "Cart"} ({cart.reduce((s, l) => s + l.qty, 0)})
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab("orders");
              void refreshBuyerDashboard();
            }}
            data-testid="marketplace-tab-my-orders"
            className={`flex-1 py-2 px-2.5 rounded-xl text-xs font-black inline-flex items-center justify-center gap-1.5 transition ${
              activeTab === "orders"
                ? "bg-emerald-600 text-white"
                : "bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-300"
            }`}
          >
            <ClipboardList className="w-3.5 h-3.5" />
            <span>{isAr ? "طلباتي لدى التجار" : "My Orders"}</span>
          </button>
          {b2bBuyerSlug && (
            <button
              type="button"
              onClick={() => {
                setActiveTab("b2b");
                void refreshB2bOrders();
              }}
              data-testid="marketplace-tab-b2b"
              className={`flex-1 py-2 px-2.5 rounded-xl text-xs font-black inline-flex items-center justify-center gap-1.5 transition ${
                activeTab === "b2b"
                  ? "bg-indigo-600 text-white"
                  : "bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300"
              }`}
            >
              <Briefcase className="w-3.5 h-3.5" />
              <span>{isAr ? "وضع B2B" : "B2B Mode"}</span>
            </button>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {checkoutError && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-bold">
              {checkoutError}
            </div>
          )}

          {b2bNotice && (
            <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs font-bold">
              {b2bNotice}
            </div>
          )}

          {/* TAB 1: CART & SPLIT CHECKOUT */}
          {activeTab === "cart" && (
            <>
              {checkoutReceipts.length > 0 && (
                <div
                  data-testid="marketplace-split-receipts"
                  className="rounded-2xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 space-y-3"
                >
                  <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300 font-black text-xs">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>
                      {isAr
                        ? `تم تقسيم وإرسال ${checkoutReceipts.length} طلب بنجاح:`
                        : `${checkoutReceipts.length} merchant order(s) submitted:`}
                    </span>
                  </div>
                  <div className="space-y-2">
                    {checkoutReceipts.map((r) => (
                      <div
                        key={r.requestId}
                        className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-900 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-black truncate">
                            {isAr ? r.tenantNameAr : r.tenantNameEn}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500">
                            {r.referenceCode} • {formatMoney(r.totalAmount, r.currency)}
                          </div>
                        </div>
                        <a
                          href={`${r.tenantUrl}/client/portal`}
                          className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[10px] font-black"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>{isAr ? "متابعة" : "Track"}</span>
                        </a>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {cartGroups.length === 0 ? (
                <div className="py-14 text-center space-y-2 text-slate-400">
                  <ShoppingCart className="w-10 h-10 mx-auto opacity-50" />
                  <p className="text-xs font-bold">
                    {isAr
                      ? "السلة فارغة — أضف أصنافاً من الكتالوج الموحد"
                      : "Your marketplace cart is empty"}
                  </p>
                </div>
              ) : (
                <>
                  {b2bBuyerSlug && (
                    <div className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 flex items-center justify-between gap-2">
                      <div className="text-xs font-bold text-indigo-800 dark:text-indigo-200">
                        {isAr
                          ? `وضع الشراء بين التجار (B2B) لمنشأة ${b2bBuyerSlug}`
                          : `B2B Buyer Mode (${b2bBuyerSlug})`}
                      </div>
                      <button
                        type="button"
                        onClick={() => onToggleB2bMode(!b2bMode)}
                        className={`px-3 py-1 rounded-lg text-[11px] font-black transition ${
                          b2bMode
                            ? "bg-indigo-600 text-white"
                            : "bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 border border-indigo-300"
                        }`}
                      >
                        {b2bMode
                          ? isAr
                            ? "مفعل (PO تلقائي)"
                            : "Active (Auto-PO)"
                          : isAr
                            ? "تفعيل B2B"
                            : "Enable B2B"}
                      </button>
                    </div>
                  )}

                  {cartGroups.map((group) => (
                    <div
                      key={group.tenantSlug}
                      data-testid={`marketplace-cart-group-${group.tenantSlug}`}
                      className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden"
                    >
                      <div
                        className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs font-black text-white"
                        style={{ backgroundColor: group.tenantBrandColor || "#059669" }}
                      >
                        <span className="truncate">
                          {isAr ? group.tenantNameAr : group.tenantNameEn}
                        </span>
                        <a
                          href={`${group.tenantUrl}/client/portal`}
                          className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white/20 hover:bg-white/30 text-[10px]"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>{isAr ? "بوابة التاجر" : "Portal"}</span>
                        </a>
                      </div>

                      <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                        {group.lines.map((line) => (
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

                      <div className="px-3.5 py-2 bg-slate-50 dark:bg-slate-900/60 flex items-center justify-between text-[11px] font-black">
                        <span className="text-slate-500">{isAr ? "إجمالي التاجر:" : "Subtotal:"}</span>
                        <span className="text-emerald-600 dark:text-emerald-400">
                          {formatMoney(group.subtotal, group.currency)}
                        </span>
                      </div>
                    </div>
                  ))}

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

                  {/* Inline Buyer Sign-In / Register when not authenticated and not in B2B mode */}
                  {!b2bMode && !buyer && (
                    <form
                      onSubmit={(e) => void handleAuthSubmit(e)}
                      className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5 bg-slate-50/70 dark:bg-slate-900/50"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-black">
                          {authMode === "login"
                            ? isAr
                              ? "تسجيل دخول حساب السوق الموحد"
                              : "Sign In to Marketplace Account"
                            : isAr
                              ? "إنشاء حساب سوق موحد"
                              : "Create Unified Marketplace Account"}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setAuthMode((m) => (m === "login" ? "register" : "login"));
                            setAuthError("");
                          }}
                          className="text-[11px] font-bold text-emerald-600 hover:underline inline-flex items-center gap-1"
                        >
                          {authMode === "login" ? (
                            <>
                              <UserPlus className="w-3 h-3" />
                              <span>{isAr ? "حساب جديد" : "Register"}</span>
                            </>
                          ) : (
                            <>
                              <LogIn className="w-3 h-3" />
                              <span>{isAr ? "لديك حساب؟" : "Sign In"}</span>
                            </>
                          )}
                        </button>
                      </div>

                      {authError && (
                        <div className="text-[11px] font-bold text-rose-600">{authError}</div>
                      )}

                      {authMode === "login" ? (
                        <input
                          type="text"
                          required
                          value={authIdentifier}
                          onChange={(e) => setAuthIdentifier(e.target.value)}
                          placeholder={isAr ? "رقم الجوال أو البريد الإلكتروني" : "Phone or Email"}
                          className="w-full px-3 py-2 rounded-xl text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                        />
                      ) : (
                        <>
                          <input
                            type="text"
                            required
                            value={authFullName}
                            onChange={(e) => setAuthFullName(e.target.value)}
                            placeholder={isAr ? "الاسم الكامل" : "Full Name"}
                            className="w-full px-3 py-2 rounded-xl text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                          />
                          <input
                            type="text"
                            value={authTradeName}
                            onChange={(e) => setAuthTradeName(e.target.value)}
                            placeholder={isAr ? "الاسم التجاري (اختياري)" : "Trade Name (optional)"}
                            className="w-full px-3 py-2 rounded-xl text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                          />
                          <input
                            type="tel"
                            required
                            value={authPhone}
                            onChange={(e) => setAuthPhone(e.target.value)}
                            placeholder={isAr ? "رقم الجوال (77xxxxxxx)" : "Mobile Phone"}
                            className="w-full px-3 py-2 rounded-xl text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                          />
                          <input
                            type="email"
                            required
                            value={authEmail}
                            onChange={(e) => setAuthEmail(e.target.value)}
                            placeholder={isAr ? "البريد الإلكتروني" : "Email"}
                            className="w-full px-3 py-2 rounded-xl text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                          />
                        </>
                      )}

                      <input
                        type="password"
                        required
                        minLength={6}
                        value={authPassword}
                        onChange={(e) => setAuthPassword(e.target.value)}
                        placeholder={isAr ? "كلمة المرور" : "Password"}
                        className="w-full px-3 py-2 rounded-xl text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                      />
                      <button
                        type="submit"
                        disabled={authBusy}
                        className="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black disabled:opacity-50"
                      >
                        {authBusy
                          ? isAr
                            ? "جاري التحقق..."
                            : "Authenticating..."
                          : authMode === "login"
                            ? isAr
                              ? "تسجيل الدخول للمتابعة"
                              : "Sign In to Continue"
                            : isAr
                              ? "إنشاء الحساب والمتابعة"
                              : "Create Account & Continue"}
                      </button>
                    </form>
                  )}
                </>
              )}
            </>
          )}

          {/* TAB 2: MY REQUESTS PER TENANT */}
          {activeTab === "orders" && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h5 className="font-black text-xs">
                  {isAr ? "طلباتي الموزعة حسب التاجر" : "My Requests Grouped by Merchant"}
                </h5>
                <button
                  type="button"
                  onClick={() => void refreshBuyerDashboard()}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-600"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>{isAr ? "تحديث" : "Refresh"}</span>
                </button>
              </div>

              {!buyer ? (
                <div className="p-6 rounded-2xl border border-slate-200 dark:border-slate-800 text-center space-y-2">
                  <p className="text-xs font-bold text-slate-500">
                    {isAr
                      ? "سجل الدخول من تبويب السلة لعرض طلباتك لدى جميع التجار"
                      : "Sign in from the Cart tab to track your requests across all merchants"}
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveTab("cart")}
                    className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-black"
                  >
                    {isAr ? "تسجيل الدخول" : "Go to Sign In"}
                  </button>
                </div>
              ) : ordersByTenant.length === 0 ? (
                <div className="p-6 rounded-2xl border border-slate-200 dark:border-slate-800 text-center text-xs font-bold text-slate-500">
                  {isAr ? "لا توجد طلبات مسجلة حتى الآن" : "No requests placed yet"}
                </div>
              ) : (
                ordersByTenant.map((grp) => (
                  <div
                    key={grp.tenantSlug}
                    className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden"
                  >
                    <div
                      className="px-3.5 py-2.5 flex items-center justify-between text-xs font-black text-white"
                      style={{ backgroundColor: grp.tenantBrandColor || "#059669" }}
                    >
                      <span className="truncate">
                        {isAr ? grp.tenantNameAr : grp.tenantNameEn}
                      </span>
                      <a
                        href={grp.portalUrl}
                        className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white/20 text-[10px]"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>{isAr ? "فتح البوابة" : "Open Portal"}</span>
                      </a>
                    </div>
                    <div className="p-3 space-y-2">
                      {grp.requests.length === 0 ? (
                        <div className="text-[11px] text-slate-400">
                          {isAr ? "لا توجد طلبات لدى هذا التاجر" : "No requests with this merchant"}
                        </div>
                      ) : (
                        grp.requests.map((r) => (
                          <div
                            key={r.id}
                            className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800 space-y-1 text-xs"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono font-black">{r.requestNumber}</span>
                              <span className="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 text-[10px] font-black">
                                {r.lifecycleStatus}
                              </span>
                            </div>
                            <div className="flex items-center justify-between text-[11px] text-slate-500">
                              <span>
                                {r.lineCount} {isAr ? "أصناف" : "lines"}
                              </span>
                              <span className="font-black text-emerald-600 dark:text-emerald-400">
                                {formatMoney(r.totalEstimated, r.currency)}
                              </span>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* TAB 3: B2B BUYER MODE */}
          {activeTab === "b2b" && b2bBuyerSlug && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-black text-xs text-indigo-800 dark:text-indigo-200">
                    {isAr
                      ? `وضع المشتري بين التجار (B2B) — ${b2bBuyerSlug}`
                      : `Tenant B2B Buyer Mode — ${b2bBuyerSlug}`}
                  </span>
                  <button
                    type="button"
                    onClick={() => onToggleB2bMode(!b2bMode)}
                    className={`px-3 py-1 rounded-lg text-[11px] font-black ${
                      b2bMode ? "bg-indigo-600 text-white" : "bg-white dark:bg-slate-900 text-indigo-700 border border-indigo-300"
                    }`}
                  >
                    {b2bMode ? (isAr ? "مفعل" : "ON") : isAr ? "تفعيل" : "OFF"}
                  </button>
                </div>
                <p className="text-[11px] text-indigo-700/80 dark:text-indigo-300/80">
                  {isAr
                    ? "عند تفعيل وضع B2B يتم إنشاء أمر شراء (PO) في نظامك وربطه تلقائياً بطلب عميل لدى التاجر البائع مع سجل تدقيق مزدوج."
                    : "When active, submitting cart items creates a Purchase Order in your ERP linked directly to a Client Order at the seller tenant."}
                </p>
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h5 className="font-black text-xs">
                    {isAr ? "أوامر الشراء الصادرة (PO ↔ طلب التاجر)" : "Outgoing B2B Orders (PO ↔ Seller Order)"}
                  </h5>
                  <button
                    type="button"
                    onClick={() => void refreshB2bOrders()}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-600"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>{isAr ? "تحديث" : "Refresh"}</span>
                  </button>
                </div>

                {b2bOrders.length === 0 ? (
                  <div className="p-6 rounded-2xl border border-slate-200 dark:border-slate-800 text-center text-xs font-bold text-slate-500">
                    {isAr ? "لا توجد أوامر شراء B2B صادرة بعد" : "No outgoing B2B Purchase Orders yet"}
                  </div>
                ) : (
                  b2bOrders.map((po) => (
                    <div
                      key={po.purchaseOrderId}
                      className="p-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 space-y-1.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-black">{po.poNumber}</span>
                        <span className="px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 text-[10px] font-black">
                          {po.sellerLifecycleStatus || po.b2bStatus}
                        </span>
                      </div>
                      <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                        {isAr ? "التاجر البائع:" : "Seller:"} {po.sellerNameAr} ({po.sourceTenantSlug})
                      </div>
                      {po.sellerRequestNumber && (
                        <div className="text-[10px] font-mono text-slate-500">
                          {isAr ? "رقم الطلب لدى البائع:" : "Seller Request:"} {po.sellerRequestNumber}
                        </div>
                      )}
                      <div className="flex items-center justify-between text-[11px] pt-1">
                        <span className="text-slate-500">
                          {po.itemCount} {isAr ? "أصناف" : "items"}
                        </span>
                        <span className="font-black text-emerald-600 dark:text-emerald-400">
                          {formatMoney(po.grandTotal, po.currency)}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer Checkout Action (Cart Tab) */}
        {activeTab === "cart" && cartGroups.length > 0 && (
          <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3 bg-slate-50/70 dark:bg-slate-900/40">
            <div className="flex items-center justify-between text-sm font-black">
              <span>{isAr ? "الإجمالي التقديري:" : "Estimated Total:"}</span>
              <span className="text-emerald-600 dark:text-emerald-400">
                {formatMoney(grandTotal, "YER")}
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
              {b2bMode && b2bBuyerSlug ? (
                <button
                  type="button"
                  disabled={b2bBusy}
                  onClick={() => void handleB2bCheckout()}
                  data-testid="marketplace-b2b-submit-btn"
                  className="flex-1 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-black transition"
                >
                  {b2bBusy
                    ? isAr
                      ? "جاري إصدار أوامر الشراء B2B..."
                      : "Sending B2B POs..."
                    : isAr
                      ? `إصدار أمر شراء B2B (${cartGroups.length} تاجر)`
                      : `Submit B2B Purchase Order (${cartGroups.length})`}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={checkoutBusy || !buyer}
                  onClick={() => void handleSplitCheckout()}
                  data-testid="marketplace-split-checkout-btn"
                  className="flex-1 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white text-xs font-black transition"
                >
                  {checkoutBusy
                    ? isAr
                      ? "جاري تقسيم وإرسال الطلبات..."
                      : "Splitting & Submitting..."
                    : !buyer
                      ? isAr
                        ? "سجل الدخول أعلاه لإتمام الطلب"
                        : "Sign In Above to Checkout"
                      : isAr
                        ? `إرسال وتقسيم الطلب (${cartGroups.length} تاجر)`
                        : `Split & Submit Orders (${cartGroups.length} merchant${cartGroups.length > 1 ? "s" : ""})`}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
