"use client";

import React, { useCallback, useEffect, useId, useMemo, useState } from "react";
import {
  AlertTriangle,
  Barcode,
  CheckCircle2,
  CreditCard,
  Globe,
  Link2,
  Package,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Search,
  Send,
  ShoppingBag,
  Trash2,
  Truck,
  UserPlus,
  Wallet,
  Warehouse as WarehouseIcon,
} from "lucide-react";
import { BarcodeScannerControl } from "@/components/barcode/BarcodeScannerControl";
import { QuickMasterCreateModal } from "@/components/QuickMasterCreateModal";
import { UasDateInput } from "@/components/UasDateInput";
import type { BarcodeResolutionCandidate } from "@/lib/barcode/barcodeEngine";
import { fmtNum } from "@/lib/formulas";
import { formatIsoToDmy, formatMoney } from "@/lib/uiFormatters";
import { openExternalOrWhatsApp } from "@/lib/nativeBridge";
import {
  printUasDocument,
  resolveLetterheadFromProfile,
  type PrintPaperFormat,
} from "@/lib/print/uasDocumentPrinter";
import type {
  UasEnterpriseProfile,
  UasTreasuryAccount,
  UasUser,
} from "@/types/uas";

interface DirectCustomerOption {
  id: string;
  code: string;
  nameAr: string;
  phone: string;
  creditLimit: number;
  pricingTier?: string;
  totalReceivable: number;
  overdueBalance?: number;
  account?: { id: string; code: string; nameAr: string } | null;
  portalAccount?: {
    id: string;
    status: string;
    email: string;
    phone: string;
  } | null;
}

interface DirectWarehouseOption {
  id: string;
  code: string;
  nameAr: string;
  isDefault?: boolean;
}

interface DirectCatalogConversion {
  unitId: string;
  unitCode?: string | null;
  unitName?: string | null;
  unit?: { id: string; code: string; nameAr: string } | null;
  factorToBase?: number | string;
  sellPrice?: number | string | null;
  bulkUnitPrice?: number | string | null;
  partialUnitPrice?: number | string | null;
}

interface DirectCatalogItem {
  id: string;
  sku: string;
  barcode?: string | null;
  nameAr: string;
  nameEn?: string | null;
  wholesalePrice: number;
  retailPrice: number;
  availableBaseQty?: number;
  baseUnitId?: string;
  defaultWarehouseId?: string | null;
  baseUnit?: { id?: string; code?: string; nameAr?: string } | null;
  conversions?: DirectCatalogConversion[];
}

interface ComposerUnitOption {
  unitId: string;
  unitCode: string;
  unitLabel: string;
  factorToBase: number;
  unitPrice: number;
}

interface ComposerLine {
  key: string;
  itemId: string | null;
  sku: string;
  description: string;
  unitId: string | null;
  unitCode: string;
  unitLabel: string;
  factorToBase: number;
  quantity: number;
  unitPrice: number;
  availableBaseQty: number | null;
  unitOptions: ComposerUnitOption[];
}

interface PostedDirectInvoiceSummary {
  saleId: string;
  invoiceNumber: string;
  customerName: string;
  customerPhone: string;
  customerAccountCode: string | null;
  date: string;
  currency: string;
  totalAmount: number;
  paidAmount: number;
  balanceDue: number;
  receiptVoucherNumber: string | null;
  outboundNumber: string | null;
  fulfillmentMode: "DIRECT_COUNTER_DISPATCH" | "QUEUE_OUTBOUND_PICK";
  hasCogsJournal: boolean;
  lines: Array<{
    description: string;
    sku: string;
    unitLabel: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
}

export interface DirectSalesInvoiceComposerProps {
  treasuryAccounts: UasTreasuryAccount[];
  currentUser?: UasUser;
  enterpriseProfile?: UasEnterpriseProfile | null;
  readOnly?: boolean;
  canEditDate?: boolean;
  onRefreshState?: () => Promise<void>;
  onToast: (msg: string) => void;
}

function buildUnitOptionsForItem(item: DirectCatalogItem): ComposerUnitOption[] {
  const opts: ComposerUnitOption[] = [];
  const baseUnitId = item.baseUnitId || item.baseUnit?.id || "";
  const baseCode = String(item.baseUnit?.code || "PIECE").toUpperCase();
  const baseLabel = item.baseUnit?.nameAr || "حبة";
  const partialPrice = Number(item.retailPrice || item.wholesalePrice || 0);

  if (baseUnitId) {
    opts.push({
      unitId: baseUnitId,
      unitCode: baseCode,
      unitLabel: baseLabel,
      factorToBase: 1,
      unitPrice: partialPrice,
    });
  }

  for (const conv of item.conversions || []) {
    const uId = conv.unitId || conv.unit?.id || "";
    if (!uId || opts.some((o) => o.unitId === uId)) continue;
    const factor = Math.max(0.0001, Number(conv.factorToBase || 1));
    const uCode = String(conv.unitCode || conv.unit?.code || "CARTON").toUpperCase();
    const uLabel = conv.unitName || conv.unit?.nameAr || (factor > 1 ? "كرتون" : baseLabel);
    const bulkP = Number(
      conv.bulkUnitPrice ?? conv.sellPrice ?? (factor > 1 ? item.wholesalePrice : partialPrice) ?? 0
    );
    const resolvedPrice =
      bulkP > 0 ? bulkP : partialPrice > 0 ? Math.round(partialPrice * factor * 100) / 100 : 0;
    opts.push({
      unitId: uId,
      unitCode: uCode,
      unitLabel: uLabel,
      factorToBase: factor,
      unitPrice: resolvedPrice,
    });
  }

  // Prefer bulk/carton tier first for commercial wholesale speed
  return opts.sort((a, b) => b.factorToBase - a.factorToBase);
}

function newLineKey(): string {
  return `dl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function DirectSalesInvoiceComposer({
  treasuryAccounts,
  currentUser,
  enterpriseProfile,
  readOnly = false,
  canEditDate = false,
  onRefreshState,
  onToast,
}: DirectSalesInvoiceComposerProps) {
  const formUid = useId();
  const [customers, setCustomers] = useState<DirectCustomerOption[]>([]);
  const [warehouses, setWarehouses] = useState<DirectWarehouseOption[]>([]);
  const [catalogItems, setCatalogItems] = useState<DirectCatalogItem[]>([]);
  const [loadingMasters, setLoadingMasters] = useState(false);

  const [customerSearch, setCustomerSearch] = useState("");
  const [selectedCustomerId, setSelectedCustomerId] = useState("");
  const [quickClientOpen, setQuickClientOpen] = useState(false);

  const [warehouseId, setWarehouseId] = useState("");
  const [fulfillmentMode, setFulfillmentMode] = useState<
    "DIRECT_COUNTER_DISPATCH" | "QUEUE_OUTBOUND_PICK"
  >("DIRECT_COUNTER_DISPATCH");

  const [itemSearch, setItemSearch] = useState("");
  const [showScanner, setShowScanner] = useState(true);
  const [lines, setLines] = useState<ComposerLine[]>([]);

  const [settlementMode, setSettlementMode] = useState<"CASH" | "CREDIT" | "SPLIT">("CASH");
  const [splitPaidInput, setSplitPaidInput] = useState("");
  const [treasuryAccountId, setTreasuryAccountId] = useState(treasuryAccounts[0]?.id || "t1");
  const [currency, setCurrency] = useState<"YER" | "SAR" | "USD">("YER");
  const [saleDate, setSaleDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState("");
  const [overrideCreditLimit, setOverrideCreditLimit] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [postedSummary, setPostedSummary] = useState<PostedDirectInvoiceSummary | null>(null);

  const canOverrideCredit =
    currentUser?.role === "SUPER_ADMIN" || currentUser?.role === "CHIEF_ACCOUNTANT";

  const loadMasters = useCallback(async () => {
    setLoadingMasters(true);
    try {
      const [custRes, whRes, itemRes] = await Promise.all([
        fetch("/api/sales/customers", { cache: "no-store" }).catch(() => null),
        fetch("/api/inventory/warehouses", { cache: "no-store" }).catch(() => null),
        fetch("/api/inventory/items?sectorType=COMMERCIAL&limit=500", { cache: "no-store" }).catch(
          () => null
        ),
      ]);
      if (custRes?.ok) {
        const d = (await custRes.json()) as { customers?: DirectCustomerOption[] };
        if (Array.isArray(d.customers)) setCustomers(d.customers);
      }
      if (whRes?.ok) {
        const d = (await whRes.json()) as { warehouses?: DirectWarehouseOption[] };
        if (Array.isArray(d.warehouses)) {
          setWarehouses(d.warehouses);
          setWarehouseId((prev) => prev || d.warehouses?.[0]?.id || "");
        }
      }
      if (itemRes?.ok) {
        const d = (await itemRes.json()) as { items?: DirectCatalogItem[] };
        if (Array.isArray(d.items)) setCatalogItems(d.items);
      }
    } finally {
      setLoadingMasters(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadMasters();
    });
    return () => {
      active = false;
    };
  }, [loadMasters]);

  const filteredCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    const activeOnly = customers.filter((c) => c.id);
    if (!q) return activeOnly.slice(0, 40);
    return activeOnly
      .filter(
        (c) =>
          c.nameAr.toLowerCase().includes(q) ||
          c.code.toLowerCase().includes(q) ||
          c.phone.toLowerCase().includes(q) ||
          (c.account?.code || "").toLowerCase().includes(q)
      )
      .slice(0, 40);
  }, [customers, customerSearch]);

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === selectedCustomerId) || null,
    [customers, selectedCustomerId]
  );

  const filteredCatalogItems = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    if (!q) return catalogItems.slice(0, 12);
    return catalogItems
      .filter(
        (it) =>
          it.nameAr.toLowerCase().includes(q) ||
          it.sku.toLowerCase().includes(q) ||
          (it.barcode || "").toLowerCase().includes(q)
      )
      .slice(0, 18);
  }, [catalogItems, itemSearch]);

  const addCatalogItemToLines = useCallback((item: DirectCatalogItem) => {
    const unitOptions = buildUnitOptionsForItem(item);
    const chosen = unitOptions[0] || {
      unitId: item.baseUnitId || "",
      unitCode: item.baseUnit?.code || "PIECE",
      unitLabel: item.baseUnit?.nameAr || "حبة",
      factorToBase: 1,
      unitPrice: Number(item.wholesalePrice || item.retailPrice || 0),
    };

    setLines((prev) => {
      const existingIdx = prev.findIndex(
        (l) => l.itemId === item.id && l.unitCode === chosen.unitCode
      );
      if (existingIdx >= 0) {
        return prev.map((l, idx) =>
          idx === existingIdx ? { ...l, quantity: l.quantity + 1 } : l
        );
      }
      return [
        ...prev,
        {
          key: newLineKey(),
          itemId: item.id,
          sku: item.sku,
          description: item.nameAr,
          unitId: chosen.unitId || null,
          unitCode: chosen.unitCode,
          unitLabel: chosen.unitLabel,
          factorToBase: chosen.factorToBase,
          quantity: 1,
          unitPrice: chosen.unitPrice,
          availableBaseQty:
            item.availableBaseQty !== undefined ? Number(item.availableBaseQty) : null,
          unitOptions,
        },
      ];
    });
  }, []);

  const handleBarcodeResolved = useCallback(
    (candidate: BarcodeResolutionCandidate) => {
      const matchedCatalog = catalogItems.find((c) => c.id === candidate.itemId);
      const unitOptions = matchedCatalog
        ? buildUnitOptionsForItem(matchedCatalog)
        : [
            {
              unitId: candidate.unitId,
              unitCode: candidate.unitCode,
              unitLabel: candidate.unitLabel,
              factorToBase: candidate.multiplierToBase || 1,
              unitPrice: Number(
                candidate.bulkUnitPrice ??
                  candidate.partialUnitPrice ??
                  candidate.wholesalePrice ??
                  candidate.retailPrice ??
                  0
              ),
            },
          ];
      const preferredPrice = Number(
        candidate.multiplierToBase > 1
          ? candidate.bulkUnitPrice ?? candidate.wholesalePrice ?? candidate.retailPrice ?? 0
          : candidate.partialUnitPrice ?? candidate.retailPrice ?? candidate.wholesalePrice ?? 0
      );

      setLines((prev) => {
        const existingIdx = prev.findIndex(
          (l) => l.itemId === candidate.itemId && l.unitCode === candidate.unitCode
        );
        if (existingIdx >= 0) {
          return prev.map((l, idx) =>
            idx === existingIdx ? { ...l, quantity: l.quantity + 1 } : l
          );
        }
        return [
          ...prev,
          {
            key: newLineKey(),
            itemId: candidate.itemId,
            sku: candidate.sku,
            description: candidate.nameAr,
            unitId: candidate.unitId || null,
            unitCode: candidate.unitCode || "PIECE",
            unitLabel: candidate.unitLabel || "حبة",
            factorToBase: candidate.multiplierToBase || 1,
            quantity: 1,
            unitPrice: preferredPrice,
            availableBaseQty: Number(candidate.availableBaseQty ?? 0),
            unitOptions,
          },
        ];
      });
      onToast(`✅ تم مسح وإضافة: ${candidate.nameAr} (${candidate.unitLabel})`);
    },
    [catalogItems, onToast]
  );

  const invoiceTotal = useMemo(
    () =>
      Math.round(
        lines.reduce(
          (sum, l) => sum + Math.max(0, Number(l.quantity) || 0) * Math.max(0, Number(l.unitPrice) || 0),
          0
        ) * 100
      ) / 100,
    [lines]
  );

  const effectivePaidNow = useMemo(() => {
    if (settlementMode === "CASH") return invoiceTotal;
    if (settlementMode === "CREDIT") return 0;
    const raw = Math.max(0, Number(splitPaidInput) || 0);
    return Math.min(invoiceTotal, raw);
  }, [settlementMode, invoiceTotal, splitPaidInput]);

  const effectiveBalanceDue = Math.max(
    0,
    Math.round((invoiceTotal - effectivePaidNow) * 100) / 100
  );

  const projectedReceivable =
    (selectedCustomer?.totalReceivable || 0) + effectiveBalanceDue;
  const creditLimitExceeded = Boolean(
    selectedCustomer &&
      selectedCustomer.creditLimit > 0 &&
      effectiveBalanceDue > 0.005 &&
      projectedReceivable > selectedCustomer.creditLimit + 0.01
  );

  function printDirectInvoice(summary: PostedDirectInvoiceSummary, format: PrintPaperFormat) {
    void printUasDocument({
      titleAr:
        format === "THERMAL_80MM"
          ? "فاتورة بيع مباشر"
          : "فاتورة مبيعات تجارية مباشرة",
      titleEn: "Direct Commercial Sales Invoice",
      documentNumber: summary.invoiceNumber,
      documentDate: formatIsoToDmy(summary.date),
      currency: summary.currency,
      status: "POSTED",
      format,
      letterhead: resolveLetterheadFromProfile(enterpriseProfile),
      printedBy: currentUser?.name || "مسؤول المبيعات",
      metadata: [
        { labelAr: "العميل", value: summary.customerName },
        ...(summary.customerAccountCode
          ? [{ labelAr: "حساب الأستاذ", value: `COA ${summary.customerAccountCode}` }]
          : []),
        ...(summary.customerPhone
          ? [{ labelAr: "الجوال", value: summary.customerPhone }]
          : []),
        ...(summary.receiptVoucherNumber
          ? [{ labelAr: "سند القبض", value: summary.receiptVoucherNumber }]
          : []),
        ...(summary.outboundNumber
          ? [{ labelAr: "أمر التجهيز بالمستودع", value: summary.outboundNumber }]
          : []),
        {
          labelAr: "طريقة التسليم",
          value:
            summary.fulfillmentMode === "QUEUE_OUTBOUND_PICK"
              ? "تجهيز وصرف عبر المستودع"
              : "صرف فوري مباشر",
        },
      ],
      summaryCards: [
        { labelAr: "إجمالي الفاتورة", value: formatMoney(summary.totalAmount, summary.currency) },
        { labelAr: "المبلغ المدفوع", value: formatMoney(summary.paidAmount, summary.currency) },
        { labelAr: "المتبقي (آجل)", value: formatMoney(summary.balanceDue, summary.currency) },
      ],
      tables: [
        {
          headingAr: "بنود الفاتورة",
          columns: [
            { key: "desc", labelAr: "الصنف" },
            { key: "unit", labelAr: "الوحدة" },
            { key: "qty", labelAr: "الكمية", numeric: true },
            { key: "price", labelAr: "السعر", numeric: true },
            { key: "total", labelAr: "الإجمالي", numeric: true },
          ],
          rows: summary.lines.map((l) => ({
            desc: l.sku ? `${l.description} (${l.sku})` : l.description,
            unit: l.unitLabel,
            qty: fmtNum(l.quantity),
            price: fmtNum(l.unitPrice),
            total: fmtNum(l.lineTotal),
          })),
          totalsRow: {
            desc: "الإجمالي",
            total: fmtNum(summary.totalAmount),
          },
        },
      ],
    });
  }

  function shareViaWhatsApp(summary: PostedDirectInvoiceSummary) {
    const companyName = enterpriseProfile?.legalNameAr || "المنشأة";
    const linesText = summary.lines
      .slice(0, 12)
      .map(
        (l, idx) =>
          `${idx + 1}. ${l.description} (${fmtNum(l.quantity)} ${l.unitLabel} × ${fmtNum(l.unitPrice)} = ${fmtNum(l.lineTotal)})`
      )
      .join("\n");
    const msg = [
      `*فاتورة مبيعات — ${companyName}*`,
      `رقم الفاتورة: ${summary.invoiceNumber}`,
      `التاريخ: ${formatIsoToDmy(summary.date)}`,
      `العميل: ${summary.customerName}`,
      "",
      linesText,
      "",
      `الإجمالي: ${formatMoney(summary.totalAmount, summary.currency)}`,
      `المدفوع: ${formatMoney(summary.paidAmount, summary.currency)}`,
      `المتبقي: ${formatMoney(summary.balanceDue, summary.currency)}`,
      summary.receiptVoucherNumber ? `سند القبض: ${summary.receiptVoucherNumber}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const digits = (summary.customerPhone || "").replace(/[^0-9]/g, "");
    const intlDigits =
      digits.length === 9 && digits.startsWith("7") ? `967${digits}` : digits;
    const url = intlDigits
      ? `https://wa.me/${intlDigits}?text=${encodeURIComponent(msg)}`
      : `https://wa.me/?text=${encodeURIComponent(msg)}`;
    openExternalOrWhatsApp(url);
  }

  async function handleSubmitDirectInvoice(e: React.FormEvent) {
    e.preventDefault();
    if (readOnly || submitting) return;
    if (!selectedCustomer) {
      onToast("يرجى اختيار العميل أو إنشاء عميل جديد أولاً");
      return;
    }
    const validLines = lines.filter(
      (l) => l.description.trim() && l.quantity > 0 && l.unitPrice >= 0
    );
    if (validLines.length === 0 || invoiceTotal <= 0) {
      onToast("يرجى إضافة صنف واحد على الأقل بقيمة أكبر من الصفر");
      return;
    }
    if (creditLimitExceeded && !overrideCreditLimit) {
      onToast(
        `⛔ تجاوز حد الائتمان المسموح للعميل (${formatMoney(selectedCustomer.creditLimit, currency)})`
      );
      return;
    }

    setSubmitting(true);
    try {
      const idempotencyKey = `direct-sale-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const res = await fetch("/api/sales", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({
          customerId: selectedCustomer.id,
          customer: selectedCustomer.nameAr,
          phone: selectedCustomer.phone,
          warehouseId: warehouseId || null,
          fulfillmentMode,
          currency,
          date: saleDate,
          credit: effectivePaidNow,
          treasuryAccountId,
          overrideCreditLimit: canOverrideCredit && overrideCreditLimit,
          harvest: "مبيعات تجارية مباشرة",
          grade:
            validLines.length === 1
              ? validLines[0].description
              : `فاتورة متعددة (${validLines.length} أصناف)`,
          notes: notes.trim(),
          items: validLines.map((l) => ({
            itemId: l.itemId,
            description: l.description,
            quantity: l.quantity,
            unitId: l.unitId,
            unitCode: l.unitCode,
            unitPrice: l.unitPrice,
            warehouseId: warehouseId || null,
          })),
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        createdId?: string;
        invoice?: {
          id: string;
          invoiceNumber: string;
          totalAmount: number;
          paidAmount: number;
          balanceDue: number;
          currency: string;
          cogsJournalEntryId: string | null;
        } | null;
        receipt?: { id: string; voucherNumber: string; amount: number } | null;
        outboundOrder?: {
          id: string;
          outboundNumber: string;
          warehouseId: string;
          status: string;
        } | null;
      };
      if (!res.ok) {
        onToast(data.error || "تعذر ترحيل فاتورة البيع المباشر");
        return;
      }

      const summary: PostedDirectInvoiceSummary = {
        saleId: data.createdId || "",
        invoiceNumber: data.invoice?.invoiceNumber || "INV-DIRECT",
        customerName: selectedCustomer.nameAr,
        customerPhone: selectedCustomer.phone,
        customerAccountCode: selectedCustomer.account?.code || null,
        date: saleDate,
        currency: data.invoice?.currency || currency,
        totalAmount: data.invoice?.totalAmount ?? invoiceTotal,
        paidAmount: data.invoice?.paidAmount ?? effectivePaidNow,
        balanceDue: data.invoice?.balanceDue ?? effectiveBalanceDue,
        receiptVoucherNumber: data.receipt?.voucherNumber || null,
        outboundNumber: data.outboundOrder?.outboundNumber || null,
        fulfillmentMode,
        hasCogsJournal: Boolean(data.invoice?.cogsJournalEntryId),
        lines: validLines.map((l) => ({
          description: l.description,
          sku: l.sku,
          unitLabel: l.unitLabel,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          lineTotal: Math.round(l.quantity * l.unitPrice * 100) / 100,
        })),
      };
      setPostedSummary(summary);
      setLines([]);
      setSplitPaidInput("");
      setNotes("");
      setOverrideCreditLimit(false);
      onToast(`✅ تم ترحيل الفاتورة ${summary.invoiceNumber} والقيد المحاسبي بنجاح`);
      await Promise.all([loadMasters(), onRefreshState?.()]);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4 text-xs" data-testid="direct-sales-invoice-composer">
      <QuickMasterCreateModal
        open={quickClientOpen}
        mode="customer"
        currentUser={currentUser}
        onClose={() => setQuickClientOpen(false)}
        onCreatedCustomer={(created) => {
          void loadMasters();
          if (created?.id) setSelectedCustomerId(created.id);
        }}
        onToast={onToast}
      />

      {/* Post-Invoice Print / Thermal / WhatsApp Action Card */}
      {postedSummary && (
        <div
          data-testid="direct-invoice-posted-banner"
          className="p-4 rounded-2xl border-2 border-emerald-400 bg-emerald-50/80 dark:bg-emerald-950/35 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-black text-emerald-900 dark:text-emerald-100 text-sm">
              <CheckCircle2 className="w-5 h-5 text-emerald-600" />
              <span>تم إصدار وترحيل فاتورة البيع المباشر: {postedSummary.invoiceNumber}</span>
            </div>
            <button
              type="button"
              onClick={() => setPostedSummary(null)}
              className="px-3 py-1 rounded-xl border border-emerald-300 dark:border-emerald-700 font-bold text-[11px]"
            >
              إغلاق / فاتورة جديدة
            </button>
          </div>
          <div className="flex flex-wrap gap-3 text-[11px] font-bold text-slate-700 dark:text-slate-200">
            <span>العميل: {postedSummary.customerName}</span>
            {postedSummary.customerAccountCode && (
              <span className="font-mono px-2 py-0.5 rounded bg-white dark:bg-slate-900">
                COA {postedSummary.customerAccountCode}
              </span>
            )}
            <span>
              الإجمالي: {formatMoney(postedSummary.totalAmount, postedSummary.currency)}
            </span>
            <span className="text-emerald-700 dark:text-emerald-300">
              المدفوع: {formatMoney(postedSummary.paidAmount, postedSummary.currency)}
            </span>
            <span className="text-rose-700 dark:text-rose-300">
              المتبقي: {formatMoney(postedSummary.balanceDue, postedSummary.currency)}
            </span>
            {postedSummary.receiptVoucherNumber && (
              <span className="font-mono px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/60">
                سند قبض: {postedSummary.receiptVoucherNumber}
              </span>
            )}
            {postedSummary.outboundNumber && (
              <span className="font-mono px-2 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900/60 text-indigo-800 dark:text-indigo-200">
                أمر تجهيز مستودع: {postedSummary.outboundNumber}
              </span>
            )}
            {postedSummary.hasCogsJournal && (
              <span className="px-2 py-0.5 rounded bg-sky-100 dark:bg-sky-900/50 text-sky-800 dark:text-sky-200">
                ✓ قيد تكلفة مبيعات (COGS) ومخزون
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => printDirectInvoice(postedSummary, "A4_PORTRAIT")}
              className="px-3.5 py-1.5 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1.5"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>طباعة فاتورة A4 PDF</span>
            </button>
            <button
              type="button"
              onClick={() => printDirectInvoice(postedSummary, "THERMAL_80MM")}
              className="px-3.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-extrabold inline-flex items-center gap-1.5"
            >
              <Receipt className="w-3.5 h-3.5" />
              <span>طباعة حرارية (80mm)</span>
            </button>
            <button
              type="button"
              onClick={() => shareViaWhatsApp(postedSummary)}
              className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold inline-flex items-center gap-1.5"
            >
              <Send className="w-3.5 h-3.5" />
              <span>مشاركة عبر واتساب</span>
            </button>
          </div>
        </div>
      )}

      <form onSubmit={handleSubmitDirectInvoice} className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Left/Main 2 Columns: Customer + Barcode/Item Lines */}
        <div className="lg:col-span-2 space-y-4">
          {/* 1) Inline Customer Selector & Create (Independent of Portal) */}
          <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-black text-sm flex items-center gap-1.5">
                <ShoppingBag className="w-4 h-4 text-emerald-600" />
                <span>العميل وحساب الأستاذ العام (112190xxx) — بيع مباشر مستقل عن البوابة</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void loadMasters()}
                  disabled={loadingMasters}
                  className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingMasters ? "animate-spin" : ""}`} />
                  <span>تحديث</span>
                </button>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => setQuickClientOpen(true)}
                    className="px-2.5 py-1 rounded-lg accent-bg font-extrabold inline-flex items-center gap-1"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>+ عميل جديد</span>
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2" />
                <input
                  id={`${formUid}-cust-search`}
                  type="text"
                  value={customerSearch}
                  onChange={(e) => setCustomerSearch(e.target.value)}
                  placeholder="بحث باسم العميل أو الجوال أو COA..."
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent pr-8 pl-3 py-2"
                />
              </div>
              <select
                id={`${formUid}-cust-select`}
                aria-label="اختيار العميل"
                data-testid="direct-composer-customer-select"
                value={selectedCustomerId}
                onChange={(e) => setSelectedCustomerId(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-bold"
              >
                <option value="">-- اختر العميل ({filteredCustomers.length}) --</option>
                {filteredCustomers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nameAr} {c.account?.code ? `· COA ${c.account.code}` : ""} ({c.phone || c.code})
                  </option>
                ))}
              </select>
            </div>

            {selectedCustomer && (
              <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-black text-slate-900 dark:text-slate-100">
                    {selectedCustomer.nameAr}
                  </span>
                  <span className="font-mono px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 font-bold">
                    COA {selectedCustomer.account?.code || "112190xxx"}
                  </span>
                  {selectedCustomer.portalAccount?.status === "ACTIVE" ? (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200 font-bold inline-flex items-center gap-1">
                      <Globe className="w-3 h-3" />
                      <span>مفعل في البوابة</span>
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200 font-bold inline-flex items-center gap-1">
                      <Link2 className="w-3 h-3" />
                      <span>عميل مباشر (غير مربوط بالبوابة)</span>
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-3 font-mono">
                  <span>
                    الحد الائتماني: <strong>{formatMoney(selectedCustomer.creditLimit, currency)}</strong>
                  </span>
                  <span className="text-rose-600 dark:text-rose-400">
                    المتبقي الحالي: <strong>{formatMoney(selectedCustomer.totalReceivable, currency)}</strong>
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* 2) Barcode Scanner & Multi-Unit Line Builder */}
          <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-black text-sm flex items-center gap-1.5">
                <Package className="w-4 h-4 text-emerald-600" />
                <span>أصناف الفاتورة (باركود / SKU / وحدات كرتون وحبة)</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowScanner((v) => !v)}
                  className={`px-2.5 py-1 rounded-lg border font-bold inline-flex items-center gap-1 ${
                    showScanner
                      ? "border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300"
                      : "border-slate-300 dark:border-slate-700"
                  }`}
                >
                  <Barcode className="w-3.5 h-3.5" />
                  <span>{showScanner ? "إخفاء الماسح" : "ماسح الباركود"}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setLines((prev) => [
                      ...prev,
                      {
                        key: newLineKey(),
                        itemId: null,
                        sku: "",
                        description: "",
                        unitId: null,
                        unitCode: "CARTON",
                        unitLabel: "كرتون",
                        factorToBase: 1,
                        quantity: 1,
                        unitPrice: 0,
                        availableBaseQty: null,
                        unitOptions: [],
                      },
                    ])
                  }
                  className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>سطر يدوي</span>
                </button>
              </div>
            </div>

            {showScanner && (
              <BarcodeScannerControl
                defaultMode="POS_SALE_LOOKUP"
                warehouseId={warehouseId || null}
                compact
                onResolved={handleBarcodeResolved}
                onToast={onToast}
              />
            )}

            <div className="space-y-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2" />
                <input
                  id={`${formUid}-item-search`}
                  type="text"
                  value={itemSearch}
                  onChange={(e) => setItemSearch(e.target.value)}
                  placeholder="إضافة صنف بالاسم أو SKU أو الباركود..."
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent pr-8 pl-3 py-2"
                />
              </div>
              {itemSearch.trim() && filteredCatalogItems.length > 0 && (
                <div className="max-h-44 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900">
                  {filteredCatalogItems.map((it) => (
                    <button
                      key={it.id}
                      type="button"
                      onClick={() => {
                        addCatalogItemToLines(it);
                        setItemSearch("");
                      }}
                      className="w-full px-3 py-2 text-right hover:bg-emerald-50 dark:hover:bg-emerald-950/30 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-bold truncate">{it.nameAr}</div>
                        <div className="text-[10px] text-slate-500 font-mono">
                          {it.sku} {it.barcode ? `• ${it.barcode}` : ""}
                        </div>
                      </div>
                      <div className="text-left shrink-0 font-mono text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                        {fmtNum(it.wholesalePrice || it.retailPrice)} {currency}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {lines.length === 0 ? (
              <div className="p-6 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-center text-slate-500">
                امسح الباركود أو ابحث عن صنف أعلاه لإضافته إلى فاتورة البيع المباشر.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-700 text-[11px] text-slate-500">
                      <th className="p-2">الصنف</th>
                      <th className="p-2">الوحدة</th>
                      <th className="p-2">الكمية</th>
                      <th className="p-2">السعر</th>
                      <th className="p-2">الإجمالي</th>
                      <th className="p-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {lines.map((line) => (
                      <tr key={line.key}>
                        <td className="p-1.5 min-w-[160px]">
                          <input
                            type="text"
                            value={line.description}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((l) =>
                                  l.key === line.key ? { ...l, description: e.target.value } : l
                                )
                              )
                            }
                            placeholder="وصف الصنف"
                            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-bold"
                          />
                          {line.availableBaseQty !== null && (
                            <div className="text-[10px] text-slate-500 font-mono mt-0.5">
                              متاح: {fmtNum(line.availableBaseQty)} (أساسي)
                            </div>
                          )}
                        </td>
                        <td className="p-1.5">
                          {line.unitOptions.length > 0 ? (
                            <select
                              aria-label="وحدة الصنف"
                              value={line.unitCode}
                              onChange={(e) => {
                                const nextOpt = line.unitOptions.find(
                                  (u) => u.unitCode === e.target.value
                                );
                                if (!nextOpt) return;
                                setLines((prev) =>
                                  prev.map((l) =>
                                    l.key === line.key
                                      ? {
                                          ...l,
                                          unitId: nextOpt.unitId,
                                          unitCode: nextOpt.unitCode,
                                          unitLabel: nextOpt.unitLabel,
                                          factorToBase: nextOpt.factorToBase,
                                          unitPrice: nextOpt.unitPrice,
                                        }
                                      : l
                                  )
                                );
                              }}
                              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-bold"
                            >
                              {line.unitOptions.map((u) => (
                                <option key={u.unitCode} value={u.unitCode}>
                                  {u.unitLabel}
                                  {u.factorToBase > 1 ? ` (×${u.factorToBase})` : ""}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span className="font-bold">{line.unitLabel}</span>
                          )}
                        </td>
                        <td className="p-1.5 w-20">
                          <input
                            type="number"
                            min="0.01"
                            step="any"
                            value={line.quantity}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((l) =>
                                  l.key === line.key
                                    ? { ...l, quantity: Math.max(0, Number(e.target.value) || 0) }
                                    : l
                                )
                              )
                            }
                            className="w-20 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-mono font-bold text-center"
                          />
                        </td>
                        <td className="p-1.5 w-28">
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={line.unitPrice}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((l) =>
                                  l.key === line.key
                                    ? { ...l, unitPrice: Math.max(0, Number(e.target.value) || 0) }
                                    : l
                                )
                              )
                            }
                            className="w-28 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-mono font-bold text-center"
                          />
                        </td>
                        <td className="p-1.5 font-mono font-black text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
                          {fmtNum(line.quantity * line.unitPrice)}
                        </td>
                        <td className="p-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setLines((prev) => prev.filter((l) => l.key !== line.key))
                            }
                            className="p-1 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                            aria-label="حذف السطر"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Warehouse, Fulfillment, Settlement & Post */}
        <div className="space-y-4">
          <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="font-black text-sm flex items-center gap-1.5">
              <WarehouseIcon className="w-4 h-4 text-emerald-600" />
              <span>المستودع والتسليم</span>
            </div>

            <div>
              <label htmlFor={`${formUid}-wh`} className="block font-bold mb-1">
                المستودع
              </label>
              <select
                id={`${formUid}-wh`}
                value={warehouseId}
                onChange={(e) => setWarehouseId(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-bold"
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.nameAr} ({w.code})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <div className="font-bold">نمط الصرف المخزني</div>
              <div className="grid grid-cols-1 gap-1.5">
                <button
                  type="button"
                  data-testid="direct-fulfillment-counter"
                  onClick={() => setFulfillmentMode("DIRECT_COUNTER_DISPATCH")}
                  className={`p-2.5 rounded-xl border text-right transition ${
                    fulfillmentMode === "DIRECT_COUNTER_DISPATCH"
                      ? "border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 font-extrabold"
                      : "border-slate-200 dark:border-slate-700"
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <Package className="w-3.5 h-3.5 text-emerald-600" />
                    <span>صرف فوري مباشر (DIRECT_COUNTER_DISPATCH)</span>
                  </div>
                  <div className="text-[10px] text-slate-500 mt-0.5">
                    خصم فوري من المخزون وترحيل قيد تكلفة المبيعات (COGS)
                  </div>
                </button>
                <button
                  type="button"
                  data-testid="direct-fulfillment-outbound"
                  onClick={() => setFulfillmentMode("QUEUE_OUTBOUND_PICK")}
                  className={`p-2.5 rounded-xl border text-right transition ${
                    fulfillmentMode === "QUEUE_OUTBOUND_PICK"
                      ? "border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40 font-extrabold"
                      : "border-slate-200 dark:border-slate-700"
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <Truck className="w-3.5 h-3.5 text-indigo-600" />
                    <span>تجهيز عبر المستودع (QUEUE_OUTBOUND_PICK)</span>
                  </div>
                  <div className="text-[10px] text-slate-500 mt-0.5">
                    حجز الكمية وإرسال أمر تجهيز إلى /api/ops/outbound
                  </div>
                </button>
              </div>
            </div>
          </div>

          <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="font-black text-sm flex items-center gap-1.5">
              <Wallet className="w-4 h-4 text-emerald-600" />
              <span>التحصيل والتسوية المالية</span>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: "CASH", label: "نقداً بالكامل" },
                  { id: "CREDIT", label: "آجل بالكامل" },
                  { id: "SPLIT", label: "دفع مقسم" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`direct-settlement-${opt.id}`}
                  onClick={() => setSettlementMode(opt.id)}
                  className={`py-2 px-2 rounded-xl font-extrabold border text-[11px] transition ${
                    settlementMode === opt.id
                      ? "accent-bg border-transparent shadow-sm"
                      : "border-slate-300 dark:border-slate-700"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {settlementMode === "SPLIT" && (
              <div>
                <label htmlFor={`${formUid}-split-paid`} className="block font-bold mb-1">
                  المبلغ المحصل نقداً الآن ({currency})
                </label>
                <input
                  id={`${formUid}-split-paid`}
                  type="number"
                  min="0"
                  max={invoiceTotal}
                  step="any"
                  value={splitPaidInput}
                  onChange={(e) => setSplitPaidInput(e.target.value)}
                  placeholder="0"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono font-bold"
                />
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor={`${formUid}-treasury`} className="block font-bold mb-1">
                  الخزينة / البنك
                </label>
                <select
                  id={`${formUid}-treasury`}
                  value={treasuryAccountId}
                  onChange={(e) => setTreasuryAccountId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-bold"
                >
                  {treasuryAccounts.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.nameAr || t.name} {t.code ? `(${t.code})` : ""}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={`${formUid}-curr`} className="block font-bold mb-1">
                  العملة
                </label>
                <select
                  id={`${formUid}-curr`}
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value as "YER" | "SAR" | "USD")}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono font-bold"
                >
                  <option value="YER">YER</option>
                  <option value="SAR">SAR</option>
                  <option value="USD">USD</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block font-bold mb-1">تاريخ الفاتورة</label>
              <UasDateInput
                value={saleDate}
                onChange={setSaleDate}
                disabled={!canEditDate}
              />
            </div>

            <div>
              <label htmlFor={`${formUid}-notes`} className="block font-bold mb-1">
                ملاحظات الفاتورة
              </label>
              <input
                id={`${formUid}-notes`}
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="ملاحظات اختيارية..."
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
              />
            </div>

            {/* Totals Summary */}
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 space-y-1.5 font-bold">
              <div className="flex justify-between">
                <span>الإجمالي:</span>
                <span className="font-mono font-black text-sm">
                  {formatMoney(invoiceTotal, currency)}
                </span>
              </div>
              <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
                <span>المدفوع نقداً (سند قبض واحد):</span>
                <span className="font-mono">{formatMoney(effectivePaidNow, currency)}</span>
              </div>
              <div className="flex justify-between text-rose-700 dark:text-rose-400">
                <span>المتبقي آجل (ذمم عملاء):</span>
                <span className="font-mono">{formatMoney(effectiveBalanceDue, currency)}</span>
              </div>
            </div>

            {creditLimitExceeded && (
              <div className="p-3 rounded-xl border border-rose-300 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 space-y-1.5 text-[11px]">
                <div className="font-black flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>تجاوز حد الائتمان المسموح</span>
                </div>
                <div>
                  الرصيد بعد الفاتورة ({formatMoney(projectedReceivable, currency)}) يتجاوز الحد
                  الائتماني ({formatMoney(selectedCustomer?.creditLimit || 0, currency)}).
                </div>
                {canOverrideCredit && (
                  <label className="inline-flex items-center gap-1.5 font-bold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={overrideCreditLimit}
                      onChange={(e) => setOverrideCreditLimit(e.target.checked)}
                    />
                    <span>تجاوز حد الائتمان بصلاحية المدير / رئيس الحسابات</span>
                  </label>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={readOnly || submitting || lines.length === 0 || !selectedCustomer}
              data-testid="direct-composer-submit-btn"
              className="w-full py-2.5 rounded-xl accent-bg font-black inline-flex items-center justify-center gap-2 disabled:opacity-45"
            >
              <CreditCard className="w-4 h-4" />
              <span>
                {submitting
                  ? "جاري إصدار الفاتورة وترحيل القيد..."
                  : "إصدار وترحيل فاتورة البيع المباشر"}
              </span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
