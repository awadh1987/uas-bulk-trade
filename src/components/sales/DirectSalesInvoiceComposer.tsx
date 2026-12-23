"use client";

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  Banknote,
  Barcode,
  Bookmark,
  CheckCircle2,
  Clock,
  CreditCard,
  FileText,
  FolderOpen,
  Globe,
  Link2,
  LockOpen,
  Package,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Save,
  Search,
  Send,
  ShoppingBag,
  Trash2,
  Truck,
  UserPlus,
  Wallet,
  Warehouse as WarehouseIcon,
  X,
} from "lucide-react";
import { BarcodeScannerControl } from "@/components/barcode/BarcodeScannerControl";
import { QuickMasterCreateModal } from "@/components/QuickMasterCreateModal";
import { UasDateInput } from "@/components/UasDateInput";
import type { BarcodeResolutionCandidate } from "@/lib/barcode/barcodeEngine";
import type { CatalogTypeaheadItem, CatalogTypeaheadUnitTier } from "@/lib/catalog/catalogSearchEngine";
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
import { UnknownBarcodeQuickModal } from "@/components/sales/UnknownBarcodeQuickModal";
import {
  applyUnitSelectionToLine,
  buildCommercialTenantUnitOptions,
  buildUnitOptionsFromTypeahead,
  computeLineStockStatus,
  createEmptyTicket,
  loadPersistedTickets,
  newLineKey,
  persistTicketsToStorage,
  resolveBulkPartialToggleTarget,
  resolveEffectiveLineUnitLabel,
  resolveLineBasePartialPrice,
  resolveLineBaseUnitLabel,
  type ActivePosShiftSummary,
  type ComposerLine,
  type CounterDrawerSessionStats,
  type CounterTicketState,
  type DirectCustomerOption,
  type DirectWarehouseOption,
  type PostedDirectInvoiceSummary,
  type ServerParkedDraft,
  type TenantUnitOfMeasureOption,
} from "@/components/sales/directSalesTypes";

export interface DirectSalesInvoiceComposerProps {
  treasuryAccounts: UasTreasuryAccount[];
  currentUser?: UasUser;
  enterpriseProfile?: UasEnterpriseProfile | null;
  readOnly?: boolean;
  canEditDate?: boolean;
  initialDraftIdToOpen?: string | null;
  initialDraftIdsToOpen?: string[];
  onConsumedInitialDraft?: () => void;
  onRefreshState?: () => Promise<void>;
  onToast: (msg: string) => void;
}

function formatHoldRemaining(expiresAt: string | null): string {
  if (!expiresAt) return "";
  const diffMs = new Date(expiresAt).getTime() - Date.now();
  if (diffMs <= 0) return "منتهي الصلاحية";
  const mins = Math.ceil(diffMs / 60_000);
  if (mins < 60) return `حجز ${mins} د`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `حجز ${hrs}س ${rem}د` : `حجز ${hrs}س`;
}

export function DirectSalesInvoiceComposer({
  treasuryAccounts,
  currentUser,
  enterpriseProfile,
  readOnly = false,
  canEditDate = false,
  initialDraftIdToOpen = null,
  initialDraftIdsToOpen,
  onConsumedInitialDraft,
  onRefreshState,
  onToast,
}: DirectSalesInvoiceComposerProps) {
  const formUid = useId();
  const tenantSlug = enterpriseProfile?.tenantSlug || "default";
  const defaultTreasuryId = treasuryAccounts[0]?.id || "t1";

  const [customers, setCustomers] = useState<DirectCustomerOption[]>([]);
  const [warehouses, setWarehouses] = useState<DirectWarehouseOption[]>([]);
  const [tenantUnits, setTenantUnits] = useState<TenantUnitOfMeasureOption[]>(() =>
    buildCommercialTenantUnitOptions([])
  );
  const [saveUnitToDirByLine, setSaveUnitToDirByLine] = useState<Record<string, boolean>>({});
  const [savingUomLineKey, setSavingUomLineKey] = useState<string | null>(null);
  const [loadingMasters, setLoadingMasters] = useState(false);

  // Multi-Ticket Counter State (persisted to localStorage per tenant)
  const [tickets, setTickets] = useState<CounterTicketState[]>(() => [
    createEmptyTicket({ index: 1, defaultWarehouseId: "", defaultTreasuryId }),
  ]);
  const [activeTicketId, setActiveTicketId] = useState<string>(() => "");
  const hydratedStorageRef = useRef(false);

  // Parked Server Drafts
  const [parkedDrafts, setParkedDrafts] = useState<ServerParkedDraft[]>([]);
  const [showDraftsDrawer, setShowDraftsDrawer] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [loadingDrafts, setLoadingDrafts] = useState(false);

  // Full-Catalog Instant Type-Ahead State (debounced + AbortController + keyboard nav)
  const [itemSearch, setItemSearch] = useState("");
  const [typeaheadOpen, setTypeaheadOpen] = useState(false);
  const [typeaheadLoading, setTypeaheadLoading] = useState(false);
  const [typeaheadResults, setTypeaheadResults] = useState<CatalogTypeaheadItem[]>([]);
  const [typeaheadMeta, setTypeaheadMeta] = useState<{
    totalCatalogCount: number;
    totalMatches: number;
    truncated: boolean;
  }>({ totalCatalogCount: 0, totalMatches: 0, truncated: false });
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const typeaheadAbortRef = useRef<AbortController | null>(null);
  const typeaheadContainerRef = useRef<HTMLDivElement | null>(null);
  const typeaheadListRef = useRef<HTMLDivElement | null>(null);

  // Barcode & Quick Modals
  const [showScanner, setShowScanner] = useState(true);
  const [quickClientOpen, setQuickClientOpen] = useState(false);
  const [unknownBarcode, setUnknownBarcode] = useState<string | null>(null);

  // Posting / Idempotency / Drawer Summary
  const [submitting, setSubmitting] = useState(false);
  const pendingIdempotencyRef = useRef<{ ticketId: string; fingerprint: string; key: string } | null>(null);
  const [postedSummary, setPostedSummary] = useState<PostedDirectInvoiceSummary | null>(null);
  const [showDrawerSummary, setShowDrawerSummary] = useState(false);
  const [activePosShift, setActivePosShift] = useState<ActivePosShiftSummary | null>(null);
  const [drawerStats, setDrawerStats] = useState<CounterDrawerSessionStats>(() => ({
    invoicesCount: 0,
    cashCollected: 0,
    creditIssued: 0,
    changeGiven: 0,
    currency: "YER",
    startedAt: new Date().toISOString(),
  }));

  const canOverrideCredit =
    currentUser?.role === "SUPER_ADMIN" || currentUser?.role === "CHIEF_ACCOUNTANT";

  // Hydrate multi-ticket state from localStorage once on mount / tenant change
  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      const saved = loadPersistedTickets(tenantSlug);
      if (saved) {
        setTickets(saved.tickets);
        setActiveTicketId(saved.activeTicketId);
      } else {
        const fresh = createEmptyTicket({
          index: 1,
          defaultWarehouseId: warehouses[0]?.id || "",
          defaultTreasuryId,
        });
        setTickets([fresh]);
        setActiveTicketId(fresh.id);
      }
      hydratedStorageRef.current = true;
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantSlug]);

  const activeTicket: CounterTicketState = useMemo(() => {
    const found = tickets.find((t) => t.id === activeTicketId);
    return found || tickets[0];
  }, [tickets, activeTicketId]);

  useEffect(() => {
    if (!hydratedStorageRef.current || !activeTicket) return;
    persistTicketsToStorage(tenantSlug, tickets, activeTicket.id);
  }, [tenantSlug, tickets, activeTicket]);

  const patchActiveTicket = useCallback(
    (updater: (prev: CounterTicketState) => CounterTicketState) => {
      setTickets((prevTickets) => {
        const targetId = prevTickets.some((t) => t.id === activeTicketId)
          ? activeTicketId
          : prevTickets[0]?.id;
        return prevTickets.map((t) =>
          t.id === targetId
            ? { ...updater(t), updatedAt: new Date().toISOString() }
            : t
        );
      });
    },
    [activeTicketId]
  );

  // Load Masters (Customers, Warehouses) + Parked Drafts + Optional Open POS Shift
  const loadParkedDrafts = useCallback(async () => {
    setLoadingDrafts(true);
    try {
      const res = await fetch("/api/sales/invoices?status=DRAFT", { cache: "no-store" }).catch(
        () => null
      );
      if (res?.ok) {
        const d = (await res.json()) as { drafts?: ServerParkedDraft[] };
        if (Array.isArray(d.drafts)) setParkedDrafts(d.drafts);
      }
    } finally {
      setLoadingDrafts(false);
    }
  }, []);

  const loadPosShiftSummary = useCallback(async () => {
    try {
      const res = await fetch("/api/pos/shifts", { cache: "no-store" }).catch(() => null);
      if (!res?.ok) {
        setActivePosShift(null);
        return;
      }
      const d = (await res.json()) as { shifts?: ActivePosShiftSummary[] };
      const open = (d.shifts || []).find((s) => s.status === "OPEN") || null;
      setActivePosShift(open);
    } catch {
      setActivePosShift(null);
    }
  }, []);

  const loadMasters = useCallback(async () => {
    setLoadingMasters(true);
    try {
      const [custRes, whRes, uomRes] = await Promise.all([
        fetch("/api/sales/customers", { cache: "no-store" }).catch(() => null),
        fetch("/api/inventory/warehouses", { cache: "no-store" }).catch(() => null),
        fetch("/api/inventory/uom", { cache: "no-store" }).catch(() => null),
      ]);
      if (custRes?.ok) {
        const d = (await custRes.json()) as { customers?: DirectCustomerOption[] };
        if (Array.isArray(d.customers)) setCustomers(d.customers);
      }
      if (whRes?.ok) {
        const d = (await whRes.json()) as { warehouses?: DirectWarehouseOption[] };
        if (Array.isArray(d.warehouses)) {
          setWarehouses(d.warehouses);
          const defWh = d.warehouses.find((w) => w.isDefault)?.id || d.warehouses[0]?.id || "";
          if (defWh) {
            setTickets((prev) =>
              prev.map((t) => (t.warehouseId ? t : { ...t, warehouseId: defWh }))
            );
          }
        }
      }
      if (uomRes?.ok) {
        const d = (await uomRes.json()) as {
          units?: Array<{
            id?: string;
            code?: string;
            nameAr?: string;
            nameEn?: string;
            isBaseDefault?: boolean;
            isCustom?: boolean;
          }>;
        };
        if (Array.isArray(d.units)) {
          setTenantUnits(buildCommercialTenantUnitOptions(d.units));
        }
      }
    } finally {
      setLoadingMasters(false);
    }
  }, []);

  const handleSaveCustomUnitToDirectory = useCallback(
    async (line: ComposerLine): Promise<{ id: string; code: string; nameAr: string } | null> => {
      const label = (line.customUnitLabel || "").trim();
      if (!label) {
        onToast("يرجى إدخال اسم الوحدة المخصصة قبل حفظها في الدليل");
        return null;
      }
      setSavingUomLineKey(line.key);
      try {
        const res = await fetch("/api/inventory/uom", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            nameAr: label,
            nameEn: label,
            isCustom: true,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          unit?: { id: string; code: string; nameAr: string; nameEn?: string; isCustom?: boolean };
        };
        if (!res.ok || !data.unit) {
          onToast(data.error || "تعذر حفظ الوحدة في دليل الوحدات");
          return null;
        }
        const savedUnit = data.unit;
        setTenantUnits((prev) =>
          buildCommercialTenantUnitOptions([
            ...prev.filter((u) => u.code !== "OTHER"),
            savedUnit,
          ])
        );
        patchActiveTicket((prev) => ({
          ...prev,
          lines: prev.lines.map((l) =>
            l.key === line.key
              ? {
                  ...l,
                  unitId: savedUnit.id,
                  unitCode: savedUnit.code,
                  unitLabel: savedUnit.nameAr,
                  customUnitLabel: "",
                }
              : l
          ),
        }));
        setSaveUnitToDirByLine((prev) => ({ ...prev, [line.key]: false }));
        onToast(`✅ تم حفظ الوحدة "${savedUnit.nameAr}" في دليل وحدات المنشأة`);
        return savedUnit;
      } finally {
        setSavingUomLineKey(null);
      }
    },
    [onToast, patchActiveTicket]
  );

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      void Promise.all([loadMasters(), loadParkedDrafts(), loadPosShiftSummary()]);
    });
    return () => {
      active = false;
    };
  }, [loadMasters, loadParkedDrafts, loadPosShiftSummary]);

  const requestedDraftIdsKey = useMemo(() => {
    const ids = new Set<string>();
    if (initialDraftIdToOpen) ids.add(initialDraftIdToOpen);
    if (Array.isArray(initialDraftIdsToOpen)) {
      for (const id of initialDraftIdsToOpen) {
        if (id) ids.add(id);
      }
    }
    return Array.from(ids).join(",");
  }, [initialDraftIdToOpen, initialDraftIdsToOpen]);

  // Auto-open one or more parked drafts (e.g. single or chained Walk-In Gate Queue session) into multi-ticket counter tabs
  useEffect(() => {
    if (!requestedDraftIdsKey) return;
    const draftIds = requestedDraftIdsKey.split(",").filter(Boolean);
    if (draftIds.length === 0) return;
    let active = true;
    Promise.all(
      draftIds.map((id) =>
        fetch(`/api/sales/invoices?draftId=${encodeURIComponent(id)}`, {
          cache: "no-store",
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((d: { draft?: ServerParkedDraft } | null) => d?.draft ?? null)
          .catch(() => null)
      )
    )
      .then((loaded) => {
        if (!active) return;
        const drafts = loaded.filter((d): d is ServerParkedDraft => Boolean(d));
        if (drafts.length === 0) return;
        let firstOpenedId = "";
        setTickets((prev) => {
          const next = [...prev];
          for (const draft of drafts) {
            const existing = next.find((t) => t.serverDraftId === draft.id);
            if (existing) {
              if (!firstOpenedId) firstOpenedId = existing.id;
              continue;
            }
            const imported: CounterTicketState = {
              id: draft.ticketId || `resumed-${draft.id}`,
              label: draft.ticketLabel || draft.invoiceNumber,
              serverDraftId: draft.id,
              draftNumber: draft.invoiceNumber,
              selectedCustomerId: draft.customerWasAutoPlaceholder ? "" : draft.customerId,
              customerSearch: "",
              warehouseId: draft.warehouseId || warehouses[0]?.id || "",
              fulfillmentMode: draft.fulfillmentMode || "DIRECT_COUNTER_DISPATCH",
              lines: draft.lines.map((l) => ({
                key: l.key || newLineKey(),
                itemId: l.itemId,
                sku: l.sku || "",
                description: l.description,
                unitId: l.unitId,
                unitCode: l.unitCode || "PIECE",
                unitLabel: l.unitLabel || "حبة",
                customUnitLabel: l.customUnitLabel || (l.unitCode === "OTHER" ? l.unitLabel : ""),
                baseUnitLabel: l.baseUnitLabel || (l.itemId ? "حبة" : "وحدة"),
                factorToBase: l.factorToBase || 1,
                quantity: l.quantity,
                unitPrice: l.unitPrice,
                listUnitPrice: l.listUnitPrice ?? l.unitPrice,
                priceOverridden: Boolean(l.priceOverridden),
                priceOverrideReason: l.priceOverrideReason || "",
                warehouseId: l.warehouseId || draft.warehouseId || null,
                availableBaseQty: null,
                unitOptions:
                  l.itemId && l.unitCode !== "OTHER"
                    ? [
                        {
                          unitId: l.unitId || "",
                          unitCode: l.unitCode || "PIECE",
                          unitLabel: l.unitLabel || "حبة",
                          factorToBase: l.factorToBase || 1,
                          bulkUnitPrice: l.unitPrice,
                          partialUnitPrice: l.unitPrice,
                          unitPrice: l.unitPrice,
                          isCatalogConversion: true,
                        },
                      ]
                    : [],
              })),
              settlementMode: draft.settlementMode || "CASH",
              splitPaidInput: draft.splitPaidInput || "",
              tenderedCashInput:
                draft.tenderedCash !== null && draft.tenderedCash !== undefined
                  ? String(draft.tenderedCash)
                  : "",
              treasuryAccountId: draft.treasuryAccountId || defaultTreasuryId,
              currency:
                draft.currency === "SAR" || draft.currency === "USD" ? draft.currency : "YER",
              saleDate: draft.date || new Date().toISOString().slice(0, 10),
              notes: draft.notes || "",
              overrideCreditLimit: Boolean(draft.overrideCreditLimit),
              creditOverrideReason: draft.creditOverrideReason || "",
              softHoldEnabled: Boolean(draft.softHold.enabled && !draft.softHold.releasedAt),
              softHoldTtlMinutes: draft.softHold.ttlMinutes || 30,
              softHoldExpiresAt: draft.softHold.expiresAt,
              updatedAt: new Date().toISOString(),
            };
            if (!firstOpenedId) firstOpenedId = imported.id;
            next.push(imported);
          }
          if (firstOpenedId) setActiveTicketId(firstOpenedId);
          return next;
        });
        onConsumedInitialDraft?.();
      })
      .catch(() => null);
    return () => {
      active = false;
    };
  }, [requestedDraftIdsKey, onConsumedInitialDraft, warehouses, defaultTreasuryId]);

  // Close type-ahead dropdown on outside click
  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (
        typeaheadContainerRef.current &&
        !typeaheadContainerRef.current.contains(e.target as Node)
      ) {
        setTypeaheadOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  // Full-Catalog Debounced Type-Ahead Fetch (triggers even on 1 character!)
  useEffect(() => {
    const q = itemSearch.trim();
    if (!q && !typeaheadOpen) {
      return;
    }
    const timer = window.setTimeout(() => {
      typeaheadAbortRef.current?.abort();
      const controller = new AbortController();
      typeaheadAbortRef.current = controller;
      setTypeaheadLoading(true);

      const params = new URLSearchParams({
        mode: "typeahead",
        sectorType: "COMMERCIAL",
        q,
        limit: "35",
      });
      if (activeTicket?.warehouseId) {
        params.set("warehouseId", activeTicket.warehouseId);
      }

      fetch(`/api/inventory/items?${params.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then((r) => (r.ok ? r.json() : null))
        .then(
          (
            data: {
              items?: CatalogTypeaheadItem[];
              totalCatalogCount?: number;
              totalMatches?: number;
              truncated?: boolean;
            } | null
          ) => {
            if (!data || controller.signal.aborted) return;
            setTypeaheadResults(Array.isArray(data.items) ? data.items : []);
            setTypeaheadMeta({
              totalCatalogCount: Number(data.totalCatalogCount || 0),
              totalMatches: Number(data.totalMatches || 0),
              truncated: Boolean(data.truncated),
            });
            setHighlightedIdx(0);
          }
        )
        .catch(() => null)
        .finally(() => {
          if (!controller.signal.aborted) setTypeaheadLoading(false);
        });
    }, 160);

    return () => {
      window.clearTimeout(timer);
    };
  }, [itemSearch, typeaheadOpen, activeTicket?.warehouseId]);

  const filteredCustomers = useMemo(() => {
    const q = (activeTicket.customerSearch || "").trim().toLowerCase();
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
  }, [customers, activeTicket.customerSearch]);

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === activeTicket.selectedCustomerId) || null,
    [customers, activeTicket.selectedCustomerId]
  );

  // Add item from full-catalog type-ahead (optionally picking a specific multi-unit tier)
  const addTypeaheadItemToLines = useCallback(
    (item: CatalogTypeaheadItem, preferredUnitCode?: string) => {
      const unitOptions = buildUnitOptionsFromTypeahead(item);
      const chosen =
        (preferredUnitCode
          ? unitOptions.find(
              (u) => u.unitCode.toUpperCase() === preferredUnitCode.toUpperCase()
            )
          : undefined) || unitOptions[0];

      patchActiveTicket((prev) => {
        const resolvedWarehouseId = prev.warehouseId || item.defaultWarehouseId || item.warehouseId || "";
        const existingIdx = prev.lines.findIndex(
          (l) => l.itemId === item.id && l.unitCode === chosen.unitCode
        );
        const nextLines =
          existingIdx >= 0
            ? prev.lines.map((l, idx) =>
                idx === existingIdx
                  ? {
                      ...l,
                      quantity: l.quantity + 1,
                      availableBaseQty: Number(item.availableBaseQty),
                    }
                  : l
              )
            : [
                ...prev.lines,
                {
                  key: newLineKey(),
                  itemId: item.id,
                  sku: item.sku,
                  description: item.nameAr,
                  unitId: chosen.unitId || null,
                  unitCode: chosen.unitCode,
                  unitLabel: chosen.unitLabel,
                  customUnitLabel: "",
                  baseUnitLabel: item.baseUnit?.nameAr || "حبة",
                  factorToBase: chosen.factorToBase,
                  quantity: 1,
                  unitPrice: chosen.unitPrice,
                  listUnitPrice: chosen.unitPrice,
                  priceOverridden: false,
                  priceOverrideReason: "",
                  warehouseId: resolvedWarehouseId || null,
                  availableBaseQty: Number(item.availableBaseQty),
                  unitOptions,
                },
              ];

        return {
          ...prev,
          warehouseId: resolvedWarehouseId,
          lines: nextLines,
        };
      });
    },
    [patchActiveTicket]
  );

  // Scan-to-increment handler coupled with BarcodeScannerControl
  const handleBarcodeResolved = useCallback(
    (candidate: BarcodeResolutionCandidate) => {
      const preferredPrice = Number(
        candidate.multiplierToBase > 1
          ? candidate.bulkUnitPrice ?? candidate.wholesalePrice ?? candidate.retailPrice ?? 0
          : candidate.partialUnitPrice ?? candidate.retailPrice ?? candidate.wholesalePrice ?? 0
      );
      const fallbackUnitOpt = {
        conversionId: candidate.conversionId ?? null,
        unitId: candidate.unitId,
        unitCode: candidate.unitCode || "PIECE",
        unitLabel: candidate.unitLabel || "حبة",
        factorToBase: candidate.multiplierToBase || 1,
        bulkUnitPrice: Number(candidate.bulkUnitPrice ?? candidate.wholesalePrice ?? preferredPrice),
        partialUnitPrice: Number(candidate.partialUnitPrice ?? candidate.retailPrice ?? preferredPrice),
        unitPrice: preferredPrice,
        isCatalogConversion: true,
      };

      patchActiveTicket((prev) => {
        const existingIdx = prev.lines.findIndex(
          (l) => l.itemId === candidate.itemId && l.unitCode === fallbackUnitOpt.unitCode
        );
        const nextLines =
          existingIdx >= 0
            ? prev.lines.map((l, idx) =>
                idx === existingIdx
                  ? {
                      ...l,
                      quantity: l.quantity + 1,
                      availableBaseQty: Number(candidate.availableBaseQty ?? l.availableBaseQty ?? 0),
                    }
                  : l
              )
            : [
                ...prev.lines,
                {
                  key: newLineKey(),
                  itemId: candidate.itemId,
                  sku: candidate.sku,
                  description: candidate.nameAr,
                  unitId: candidate.unitId || null,
                  unitCode: fallbackUnitOpt.unitCode,
                  unitLabel: fallbackUnitOpt.unitLabel,
                  customUnitLabel: "",
                  baseUnitLabel: candidate.multiplierToBase === 1 ? fallbackUnitOpt.unitLabel : "حبة",
                  factorToBase: fallbackUnitOpt.factorToBase,
                  quantity: 1,
                  unitPrice: preferredPrice,
                  listUnitPrice: preferredPrice,
                  priceOverridden: false,
                  priceOverrideReason: "",
                  warehouseId: prev.warehouseId || null,
                  availableBaseQty: Number(candidate.availableBaseQty ?? 0),
                  unitOptions: [fallbackUnitOpt],
                },
              ];
        return { ...prev, lines: nextLines };
      });
      onToast(`✅ تم مسح وإضافة: ${candidate.nameAr} (${candidate.unitLabel})`);
    },
    [patchActiveTicket, onToast]
  );

  // Keyboard navigation for bounded type-ahead dropdown
  function handleTypeaheadKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!typeaheadOpen && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      setTypeaheadOpen(true);
      return;
    }
    if (!typeaheadOpen) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightedIdx((prev) =>
        typeaheadResults.length > 0 ? Math.min(typeaheadResults.length - 1, prev + 1) : 0
      );
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightedIdx((prev) => Math.max(0, prev - 1));
    } else if (e.key === "Enter") {
      if (typeaheadResults[highlightedIdx]) {
        e.preventDefault();
        addTypeaheadItemToLines(typeaheadResults[highlightedIdx]);
        setItemSearch("");
        setTypeaheadOpen(false);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      setTypeaheadOpen(false);
    }
  }

  // Keep active keyboard item scrolled into view
  useEffect(() => {
    if (!typeaheadOpen || !typeaheadListRef.current) return;
    const activeEl = typeaheadListRef.current.querySelector(
      `[data-typeahead-idx="${highlightedIdx}"]`
    ) as HTMLElement | null;
    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }, [highlightedIdx, typeaheadOpen]);

  // Multi-Ticket Tab Actions
  function handleAddNewTicket() {
    const nextNum = tickets.length + 1;
    const defWh = activeTicket?.warehouseId || warehouses[0]?.id || "";
    const fresh = createEmptyTicket({
      index: nextNum,
      defaultWarehouseId: defWh,
      defaultTreasuryId: activeTicket?.treasuryAccountId || defaultTreasuryId,
    });
    setTickets((prev) => [...prev, fresh]);
    setActiveTicketId(fresh.id);
    setItemSearch("");
    setTypeaheadOpen(false);
  }

  function handleCloseTicket(ticketId: string) {
    setTickets((prev) => {
      if (prev.length <= 1) {
        const replacement = createEmptyTicket({
          index: 1,
          defaultWarehouseId: warehouses[0]?.id || "",
          defaultTreasuryId,
        });
        setActiveTicketId(replacement.id);
        return [replacement];
      }
      const next = prev.filter((t) => t.id !== ticketId);
      if (ticketId === activeTicket.id) {
        setActiveTicketId(next[0].id);
      }
      return next;
    });
  }

  // Totals, Tendered Cash & Change, Credit Guard
  const invoiceTotal = useMemo(
    () =>
      Math.round(
        activeTicket.lines.reduce(
          (sum, l) =>
            sum +
            Math.max(0, Number(l.quantity) || 0) * Math.max(0, Number(l.unitPrice) || 0),
          0
        ) * 100
      ) / 100,
    [activeTicket.lines]
  );

  const effectivePaidNow = useMemo(() => {
    if (activeTicket.settlementMode === "CASH") return invoiceTotal;
    if (activeTicket.settlementMode === "CREDIT") return 0;
    const raw = Math.max(0, Number(activeTicket.splitPaidInput) || 0);
    return Math.min(invoiceTotal, raw);
  }, [activeTicket.settlementMode, activeTicket.splitPaidInput, invoiceTotal]);

  const effectiveBalanceDue = Math.max(
    0,
    Math.round((invoiceTotal - effectivePaidNow) * 100) / 100
  );

  const tenderedCashNumber = useMemo(() => {
    const raw = (activeTicket.tenderedCashInput || "").trim();
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
  }, [activeTicket.tenderedCashInput]);

  const changeDue = useMemo(() => {
    if (tenderedCashNumber === null || effectivePaidNow <= 0) return 0;
    return Math.max(0, Math.round((tenderedCashNumber - effectivePaidNow) * 100) / 100);
  }, [tenderedCashNumber, effectivePaidNow]);

  const cashShortfall =
    tenderedCashNumber !== null &&
    effectivePaidNow > 0 &&
    tenderedCashNumber + 0.005 < effectivePaidNow;

  const projectedReceivable =
    (selectedCustomer?.totalReceivable || 0) + effectiveBalanceDue;
  const creditLimitExceeded = Boolean(
    selectedCustomer &&
      selectedCustomer.creditLimit > 0 &&
      effectiveBalanceDue > 0.005 &&
      projectedReceivable > selectedCustomer.creditLimit + 0.01
  );

  const overriddenLines = useMemo(
    () =>
      activeTicket.lines.filter(
        (l) =>
          l.listUnitPrice !== null &&
          l.listUnitPrice > 0 &&
          Math.abs(l.unitPrice - l.listUnitPrice) > 0.005
      ),
    [activeTicket.lines]
  );

  // Save / Park Current Ticket as Tenant-Scoped DRAFT Invoice (+ optional TTL Soft Hold)
  async function handleSaveDraftTicket() {
    if (readOnly || savingDraft || !activeTicket) return;
    if (activeTicket.lines.length === 0) {
      onToast("أضف صنفاً واحداً على الأقل قبل حفظ المسودة");
      return;
    }
    setSavingDraft(true);
    try {
      const res = await fetch("/api/sales/invoices", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": `draft-save-${activeTicket.id}-${Date.now()}`,
        },
        body: JSON.stringify({
          action: "SAVE_DRAFT",
          draftId: activeTicket.serverDraftId,
          ticketId: activeTicket.id,
          ticketLabel: activeTicket.label,
          customerId: activeTicket.selectedCustomerId || null,
          warehouseId: activeTicket.warehouseId || null,
          fulfillmentMode: activeTicket.fulfillmentMode,
          settlementMode: activeTicket.settlementMode,
          splitPaidInput: activeTicket.splitPaidInput,
          tenderedCash: tenderedCashNumber,
          treasuryAccountId: activeTicket.treasuryAccountId,
          currency: activeTicket.currency,
          date: activeTicket.saleDate,
          notes: activeTicket.notes,
          overrideCreditLimit: activeTicket.overrideCreditLimit,
          creditOverrideReason: activeTicket.creditOverrideReason || null,
          softHoldEnabled: activeTicket.softHoldEnabled,
          softHoldTtlMinutes: activeTicket.softHoldTtlMinutes,
          items: activeTicket.lines.map((l) => {
            const effLabel = resolveEffectiveLineUnitLabel(l);
            return {
              key: l.key,
              itemId: l.itemId,
              sku: l.sku,
              description: l.description,
              unitId: l.unitId,
              unitCode: l.unitCode,
              unitLabel: effLabel,
              customUnitLabel: l.unitCode === "OTHER" ? (l.customUnitLabel || effLabel) : "",
              baseUnitLabel: resolveLineBaseUnitLabel(l),
              factorToBase: l.factorToBase,
              quantity: l.quantity,
              unitPrice: l.unitPrice,
              listUnitPrice: l.listUnitPrice,
              priceOverridden: l.priceOverridden,
              priceOverrideReason: l.priceOverrideReason || null,
              warehouseId: l.warehouseId || activeTicket.warehouseId || null,
            };
          }),
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        draft?: ServerParkedDraft;
      };
      if (!res.ok || !data.draft) {
        onToast(data.error || "تعذر حفظ مسودة الفاتورة");
        return;
      }
      const savedDraft = data.draft;
      patchActiveTicket((prev) => ({
        ...prev,
        serverDraftId: savedDraft.id,
        draftNumber: savedDraft.invoiceNumber,
        softHoldEnabled: savedDraft.softHold.enabled,
        softHoldExpiresAt: savedDraft.softHold.expiresAt,
      }));
      onToast(
        `✅ تم حفظ المسودة ${savedDraft.invoiceNumber}${savedDraft.softHold.enabled ? ` مع حجز مبدئي للمخزون (${savedDraft.softHold.ttlMinutes} د)` : ""}`
      );
      await loadParkedDrafts();
    } finally {
      setSavingDraft(false);
    }
  }

  function handleResumeParkedDraft(draft: ServerParkedDraft) {
    const existingTab = tickets.find((t) => t.serverDraftId === draft.id);
    if (existingTab) {
      setActiveTicketId(existingTab.id);
      setShowDraftsDrawer(false);
      onToast(`تم فتح التذكرة ${existingTab.label} (${draft.invoiceNumber})`);
      return;
    }

    const resumedTicket: CounterTicketState = {
      id: draft.ticketId || `resumed-${draft.id}`,
      label: draft.ticketLabel || draft.invoiceNumber,
      serverDraftId: draft.id,
      draftNumber: draft.invoiceNumber,
      selectedCustomerId: draft.customerWasAutoPlaceholder ? "" : draft.customerId,
      customerSearch: "",
      warehouseId: draft.warehouseId || warehouses[0]?.id || "",
      fulfillmentMode: draft.fulfillmentMode || "DIRECT_COUNTER_DISPATCH",
      lines: draft.lines.map((l) => ({
        key: l.key || newLineKey(),
        itemId: l.itemId,
        sku: l.sku || "",
        description: l.description,
        unitId: l.unitId,
        unitCode: l.unitCode || "PIECE",
        unitLabel: l.unitLabel || "حبة",
        customUnitLabel: l.customUnitLabel || (l.unitCode === "OTHER" ? l.unitLabel : ""),
        baseUnitLabel: l.baseUnitLabel || (l.itemId ? "حبة" : "وحدة"),
        factorToBase: l.factorToBase || 1,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        listUnitPrice: l.listUnitPrice ?? l.unitPrice,
        priceOverridden: Boolean(l.priceOverridden),
        priceOverrideReason: l.priceOverrideReason || "",
        warehouseId: l.warehouseId || draft.warehouseId || null,
        availableBaseQty: null,
        unitOptions: l.itemId && l.unitCode !== "OTHER"
          ? [
              {
                unitId: l.unitId || "",
                unitCode: l.unitCode || "PIECE",
                unitLabel: l.unitLabel || "حبة",
                factorToBase: l.factorToBase || 1,
                bulkUnitPrice: l.unitPrice,
                partialUnitPrice: l.unitPrice,
                unitPrice: l.unitPrice,
                isCatalogConversion: true,
              },
            ]
          : [],
      })),
      settlementMode: draft.settlementMode || "CASH",
      splitPaidInput: draft.splitPaidInput || "",
      tenderedCashInput:
        draft.tenderedCash !== null && draft.tenderedCash !== undefined
          ? String(draft.tenderedCash)
          : "",
      treasuryAccountId: draft.treasuryAccountId || defaultTreasuryId,
      currency:
        draft.currency === "SAR" || draft.currency === "USD" ? draft.currency : "YER",
      saleDate: draft.date || new Date().toISOString().slice(0, 10),
      notes: draft.notes || "",
      overrideCreditLimit: Boolean(draft.overrideCreditLimit),
      creditOverrideReason: draft.creditOverrideReason || "",
      softHoldEnabled: Boolean(draft.softHold.enabled && !draft.softHold.releasedAt),
      softHoldTtlMinutes: draft.softHold.ttlMinutes || 30,
      softHoldExpiresAt: draft.softHold.expiresAt,
      updatedAt: new Date().toISOString(),
    };

    setTickets((prev) => [...prev, resumedTicket]);
    setActiveTicketId(resumedTicket.id);
    setShowDraftsDrawer(false);
    onToast(`✅ تم استئناف المسودة ${draft.invoiceNumber} في تذكرة مستقلة`);
  }

  async function handleReleaseDraftHold(draftId: string) {
    const res = await fetch("/api/sales/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "RELEASE_DRAFT_HOLD", draftId }),
    });
    const data = (await res.json()) as { error?: string; releasedLinesCount?: number };
    if (!res.ok) {
      onToast(data.error || "تعذر فك الحجز المبدئي");
      return;
    }
    setTickets((prev) =>
      prev.map((t) =>
        t.serverDraftId === draftId
          ? { ...t, softHoldEnabled: false, softHoldExpiresAt: null }
          : t
      )
    );
    onToast(`🔓 تم فك الحجز المبدئي (${data.releasedLinesCount || 0} سطر)`);
    await loadParkedDrafts();
  }

  async function handleDeleteParkedDraft(draftId: string) {
    const res = await fetch(`/api/sales/invoices?id=${encodeURIComponent(draftId)}`, {
      method: "DELETE",
    });
    const data = (await res.json()) as { error?: string; invoiceNumber?: string };
    if (!res.ok) {
      onToast(data.error || "تعذر حذف المسودة");
      return;
    }
    setTickets((prev) =>
      prev.map((t) =>
        t.serverDraftId === draftId
          ? { ...t, serverDraftId: null, draftNumber: null, softHoldEnabled: false, softHoldExpiresAt: null }
          : t
      )
    );
    onToast(`🗑️ تم حذف المسودة ${data.invoiceNumber || ""} وفك أي حجز مرتبط`);
    await loadParkedDrafts();
  }

  // Print Helpers (Thermal 80mm / A4 RTL PDF / Draft Preview / Drawer X-Summary)
  function printDirectInvoice(
    summary: PostedDirectInvoiceSummary,
    format: PrintPaperFormat,
    docStatus: "POSTED" | "DRAFT" = "POSTED"
  ) {
    void printUasDocument({
      titleAr:
        docStatus === "DRAFT"
          ? "مسودة فاتورة بيع مباشر"
          : format === "THERMAL_80MM"
            ? "إيصال بيع نقدي مباشر"
            : "فاتورة مبيعات تجارية مباشرة",
      titleEn:
        docStatus === "DRAFT"
          ? "Draft Direct Sales Invoice"
          : format === "THERMAL_80MM"
            ? "Direct Cash Sales Receipt"
            : "Direct Commercial Sales Invoice",
      documentNumber: summary.invoiceNumber,
      documentDate: formatIsoToDmy(summary.date),
      currency: summary.currency,
      status: docStatus,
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
        ...(summary.tenderedCash !== null
          ? [
              {
                labelAr: "النقد المستلم",
                value: formatMoney(summary.tenderedCash, summary.currency),
              },
              {
                labelAr: "الباقي للعميل",
                value: formatMoney(summary.changeDue, summary.currency),
              },
            ]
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
        {
          labelAr: "المدفوع نقداً",
          value: formatMoney(summary.paidAmount, summary.currency),
          tone: "emerald",
        },
        ...(summary.tenderedCash !== null && summary.changeDue > 0
          ? [
              {
                labelAr: "الباقي للعميل",
                value: formatMoney(summary.changeDue, summary.currency),
                tone: "indigo" as const,
              },
            ]
          : []),
        {
          labelAr: "المتبقي (آجل)",
          value: formatMoney(summary.balanceDue, summary.currency),
          tone: summary.balanceDue > 0 ? "rose" : "neutral",
        },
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

  function printCurrentTicketPreview(format: PrintPaperFormat) {
    if (!activeTicket || activeTicket.lines.length === 0) {
      onToast("أضف صنفاً واحداً على الأقل لمعاينة الطباعة");
      return;
    }
    printDirectInvoice(
      {
        saleId: activeTicket.serverDraftId || activeTicket.id,
        invoiceNumber: activeTicket.draftNumber || activeTicket.label,
        customerName: selectedCustomer?.nameAr || "عميل نقدي مباشر",
        customerPhone: selectedCustomer?.phone || "",
        customerAccountCode: selectedCustomer?.account?.code || null,
        date: activeTicket.saleDate,
        currency: activeTicket.currency,
        totalAmount: invoiceTotal,
        paidAmount: effectivePaidNow,
        balanceDue: effectiveBalanceDue,
        tenderedCash: tenderedCashNumber,
        changeDue,
        receiptVoucherNumber: null,
        outboundNumber: null,
        fulfillmentMode: activeTicket.fulfillmentMode,
        hasCogsJournal: false,
        lines: activeTicket.lines.map((l) => ({
          description: l.description,
          sku: l.sku,
          unitLabel: resolveEffectiveLineUnitLabel(l),
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          lineTotal: Math.round(l.quantity * l.unitPrice * 100) / 100,
        })),
      },
      format,
      "DRAFT"
    );
  }

  function printDrawerSummaryThermal() {
    void printUasDocument({
      titleAr: "ملخص درج المبيعات والوردية (X-Summary)",
      titleEn: "Counter Drawer & Shift Summary",
      documentNumber: activePosShift?.shiftNumber || `SHIFT-${new Date().toISOString().slice(0, 10)}`,
      documentDate: formatIsoToDmy(new Date().toISOString().slice(0, 10)),
      currency: drawerStats.currency,
      status: "POSTED",
      format: "THERMAL_80MM",
      letterhead: resolveLetterheadFromProfile(enterpriseProfile),
      printedBy: currentUser?.name || "مسؤول المبيعات",
      metadata: [
        { labelAr: "أمين الصندوق / البائع", value: currentUser?.name || "مسؤول المبيعات" },
        ...(activePosShift
          ? [
              { labelAr: "رقم الوردية المفتوحة", value: activePosShift.shiftNumber },
              { labelAr: "نقطة البيع", value: activePosShift.registerCode },
              {
                labelAr: "النقد المتوقع بالوردية",
                value: formatMoney(activePosShift.expectedCashBase, drawerStats.currency),
              },
            ]
          : []),
      ],
      summaryCards: [
        { labelAr: "فواتير الجلسة", value: String(drawerStats.invoicesCount) },
        {
          labelAr: "النقد المحصل",
          value: formatMoney(drawerStats.cashCollected, drawerStats.currency),
          tone: "emerald",
        },
        {
          labelAr: "الآجل المسجل",
          value: formatMoney(drawerStats.creditIssued, drawerStats.currency),
          tone: "rose",
        },
        {
          labelAr: "الباقي المصروف للعملاء",
          value: formatMoney(drawerStats.changeGiven, drawerStats.currency),
          tone: "indigo",
        },
      ],
    });
  }

  function shareViaWhatsApp(summary: PostedDirectInvoiceSummary) {
    const companyName = enterpriseProfile?.legalNameAr || "المنشأة";
    const linesText = summary.lines
      .slice(0, 15)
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
      summary.tenderedCash !== null && summary.changeDue > 0
        ? `المستلم: ${formatMoney(summary.tenderedCash, summary.currency)} | الباقي: ${formatMoney(summary.changeDue, summary.currency)}`
        : "",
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

  // Submit / Post Active Ticket with X-Idempotency-Key + Audit Overrides + Tendered Cash
  async function handleSubmitDirectInvoice(e: React.FormEvent) {
    e.preventDefault();
    if (readOnly || submitting || !activeTicket) return;
    if (!selectedCustomer) {
      onToast("يرجى اختيار العميل أو إنشاء عميل جديد أولاً");
      return;
    }
    const validLines = activeTicket.lines.filter(
      (l) => l.description.trim() && l.quantity > 0 && l.unitPrice >= 0
    );
    if (validLines.length === 0 || invoiceTotal <= 0) {
      onToast("يرجى إضافة صنف واحد على الأقل بقيمة أكبر من الصفر");
      return;
    }
    if (creditLimitExceeded && !activeTicket.overrideCreditLimit) {
      onToast(
        `⛔ تجاوز حد الائتمان المسموح للعميل (${formatMoney(selectedCustomer.creditLimit, activeTicket.currency)})`
      );
      return;
    }
    if (cashShortfall) {
      onToast("المبلغ المستلم من العميل أقل من المبلغ المطلوب دفعه نقداً");
      return;
    }

    const missingCustomUnit = validLines.find(
      (l) => l.unitCode === "OTHER" && !(l.customUnitLabel || "").trim()
    );
    if (missingCustomUnit) {
      onToast(`يرجى إدخال اسم الوحدة المخصصة للصنف: ${missingCustomUnit.description}`);
      return;
    }

    // If any OTHER line has "حفظ في دليل الوحدات" checked, persist to /api/inventory/uom first
    const resolvedLinesForSubmit: ComposerLine[] = [];
    for (const line of validLines) {
      if (line.unitCode === "OTHER" && saveUnitToDirByLine[line.key] && (line.customUnitLabel || "").trim()) {
        const savedUom = await handleSaveCustomUnitToDirectory(line);
        if (savedUom) {
          resolvedLinesForSubmit.push({
            ...line,
            unitId: savedUom.id,
            unitCode: savedUom.code,
            unitLabel: savedUom.nameAr,
            customUnitLabel: "",
          });
          continue;
        }
      }
      resolvedLinesForSubmit.push(line);
    }

    const payloadFingerprint = JSON.stringify({
      t: activeTicket.id,
      c: selectedCustomer.id,
      total: invoiceTotal,
      paid: effectivePaidNow,
      lines: resolvedLinesForSubmit.map((l) => [
        l.itemId,
        l.unitCode,
        resolveEffectiveLineUnitLabel(l),
        l.factorToBase,
        l.quantity,
        l.unitPrice,
      ]),
    });
    if (
      !pendingIdempotencyRef.current ||
      pendingIdempotencyRef.current.ticketId !== activeTicket.id ||
      pendingIdempotencyRef.current.fingerprint !== payloadFingerprint
    ) {
      pendingIdempotencyRef.current = {
        ticketId: activeTicket.id,
        fingerprint: payloadFingerprint,
        key: `direct-sale-${activeTicket.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      };
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/sales", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": pendingIdempotencyRef.current.key,
        },
        body: JSON.stringify({
          draftId: activeTicket.serverDraftId,
          customerId: selectedCustomer.id,
          customer: selectedCustomer.nameAr,
          phone: selectedCustomer.phone,
          warehouseId: activeTicket.warehouseId || null,
          fulfillmentMode: activeTicket.fulfillmentMode,
          currency: activeTicket.currency,
          date: activeTicket.saleDate,
          credit: effectivePaidNow,
          tenderedCash: tenderedCashNumber,
          treasuryAccountId: activeTicket.treasuryAccountId,
          overrideCreditLimit: canOverrideCredit && activeTicket.overrideCreditLimit,
          creditOverrideReason: activeTicket.creditOverrideReason.trim() || null,
          priceOverrides: overriddenLines.map((l) => ({
            itemId: l.itemId,
            sku: l.sku,
            description: l.description,
            unitCode: l.unitCode,
            listPrice: l.listUnitPrice ?? l.unitPrice,
            overriddenPrice: l.unitPrice,
            reason: l.priceOverrideReason.trim() || null,
          })),
          harvest: "مبيعات تجارية مباشرة",
          grade:
            validLines.length === 1
              ? validLines[0].description
              : `فاتورة متعددة (${validLines.length} أصناف)`,
          notes: activeTicket.notes.trim(),
          items: resolvedLinesForSubmit.map((l) => {
            const effLabel = resolveEffectiveLineUnitLabel(l);
            return {
              itemId: l.itemId,
              description: l.description,
              quantity: l.quantity,
              unitId: l.unitId,
              unitCode: l.unitCode,
              unitLabel: effLabel,
              customUnitLabel: l.unitCode === "OTHER" ? (l.customUnitLabel || effLabel) : null,
              factorToBase: l.factorToBase,
              unitPrice: l.unitPrice,
              listUnitPrice: l.listUnitPrice,
              priceOverrideReason: l.priceOverrideReason.trim() || null,
              warehouseId: l.warehouseId || activeTicket.warehouseId || null,
            };
          }),
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        createdId?: string;
        tenderedCash?: number | null;
        changeDue?: number;
        priceOverridesCount?: number;
        convertedFromDraftNumber?: string | null;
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

      pendingIdempotencyRef.current = null;

      const summary: PostedDirectInvoiceSummary = {
        saleId: data.createdId || "",
        invoiceNumber: data.invoice?.invoiceNumber || "INV-DIRECT",
        customerName: selectedCustomer.nameAr,
        customerPhone: selectedCustomer.phone,
        customerAccountCode: selectedCustomer.account?.code || null,
        date: activeTicket.saleDate,
        currency: data.invoice?.currency || activeTicket.currency,
        totalAmount: data.invoice?.totalAmount ?? invoiceTotal,
        paidAmount: data.invoice?.paidAmount ?? effectivePaidNow,
        balanceDue: data.invoice?.balanceDue ?? effectiveBalanceDue,
        tenderedCash: data.tenderedCash ?? tenderedCashNumber,
        changeDue: data.changeDue ?? changeDue,
        receiptVoucherNumber: data.receipt?.voucherNumber || null,
        outboundNumber: data.outboundOrder?.outboundNumber || null,
        fulfillmentMode: activeTicket.fulfillmentMode,
        hasCogsJournal: Boolean(data.invoice?.cogsJournalEntryId),
        convertedFromDraftNumber: data.convertedFromDraftNumber ?? null,
        priceOverridesCount: data.priceOverridesCount ?? overriddenLines.length,
        lines: resolvedLinesForSubmit.map((l) => ({
          description: l.description,
          sku: l.sku,
          unitLabel: resolveEffectiveLineUnitLabel(l),
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          lineTotal: Math.round(l.quantity * l.unitPrice * 100) / 100,
        })),
      };

      setPostedSummary(summary);
      setDrawerStats((prev) => ({
        ...prev,
        invoicesCount: prev.invoicesCount + 1,
        cashCollected: Math.round((prev.cashCollected + summary.paidAmount) * 100) / 100,
        creditIssued: Math.round((prev.creditIssued + summary.balanceDue) * 100) / 100,
        changeGiven: Math.round((prev.changeGiven + summary.changeDue) * 100) / 100,
        currency: summary.currency,
      }));

      // Reset current ticket cleanly (leaving sibling multi-tickets untouched!)
      patchActiveTicket((prev) => ({
        ...prev,
        serverDraftId: null,
        draftNumber: null,
        lines: [],
        splitPaidInput: "",
        tenderedCashInput: "",
        notes: "",
        overrideCreditLimit: false,
        creditOverrideReason: "",
        softHoldEnabled: false,
        softHoldExpiresAt: null,
      }));

      onToast(`✅ تم ترحيل الفاتورة ${summary.invoiceNumber} والقيد المحاسبي بنجاح`);
      await Promise.all([loadMasters(), loadParkedDrafts(), loadPosShiftSummary(), onRefreshState?.()]);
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
          if (created?.id) {
            patchActiveTicket((prev) => ({ ...prev, selectedCustomerId: created.id }));
          }
        }}
        onToast={onToast}
      />

      <UnknownBarcodeQuickModal
        open={Boolean(unknownBarcode)}
        barcode={unknownBarcode || ""}
        warehouseId={activeTicket?.warehouseId || null}
        currency={activeTicket?.currency || "YER"}
        onClose={() => setUnknownBarcode(null)}
        onLinkedOrCreated={(item, unitCode) => {
          addTypeaheadItemToLines(item, unitCode);
        }}
        onToast={onToast}
      />

      {/* Multi-Ticket Counter Strip + Parked Drafts + Drawer/Shift Hook */}
      <div className="card-surface rounded-2xl p-3 border border-slate-200 dark:border-slate-800 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="تذاكر البيع المباشر">
            {tickets.map((tkt) => {
              const isSelected = tkt.id === activeTicket.id;
              const tktTotal = tkt.lines.reduce(
                (s, l) => s + Math.max(0, l.quantity) * Math.max(0, l.unitPrice),
                0
              );
              return (
                <div
                  key={tkt.id}
                  data-testid={`counter-ticket-tab-${tkt.id}`}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border transition ${
                    isSelected
                      ? "accent-bg border-transparent shadow-sm font-black"
                      : "border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold hover:border-emerald-400"
                  }`}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => setActiveTicketId(tkt.id)}
                    className="inline-flex items-center gap-1.5"
                  >
                    <span>{tkt.label}</span>
                    {tkt.lines.length > 0 && (
                      <span
                        className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono ${
                          isSelected
                            ? "bg-white/20"
                            : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200"
                        }`}
                      >
                        {tkt.lines.length} · {fmtNum(tktTotal)}
                      </span>
                    )}
                    {tkt.softHoldEnabled && (
                      <Clock className="w-3 h-3 text-amber-400" aria-label="حجز مبدئي نشط" />
                    )}
                  </button>
                  {tickets.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleCloseTicket(tkt.id)}
                      aria-label={`إغلاق ${tkt.label}`}
                      className="p-0.5 rounded hover:bg-black/15"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              );
            })}
            <button
              type="button"
              data-testid="counter-add-ticket-btn"
              onClick={handleAddNewTicket}
              className="px-3 py-1.5 rounded-xl border border-dashed border-emerald-500 text-emerald-700 dark:text-emerald-300 font-extrabold inline-flex items-center gap-1 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>+ فاتورة جديدة</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {!readOnly && (
              <button
                type="button"
                data-testid="counter-save-draft-btn"
                disabled={savingDraft || activeTicket.lines.length === 0}
                onClick={() => void handleSaveDraftTicket()}
                className="px-2.5 py-1.5 rounded-xl border border-amber-400 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 font-extrabold inline-flex items-center gap-1 disabled:opacity-45"
              >
                <Bookmark className="w-3.5 h-3.5" />
                <span>{savingDraft ? "جاري الحفظ..." : activeTicket.serverDraftId ? "تحديث المسودة" : "تعليق / حفظ مسودة"}</span>
              </button>
            )}
            <button
              type="button"
              data-testid="counter-drafts-toggle-btn"
              onClick={() => {
                setShowDraftsDrawer((v) => !v);
                void loadParkedDrafts();
              }}
              className="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1"
            >
              <FolderOpen className="w-3.5 h-3.5 text-indigo-600" />
              <span>المسودات المعلقة ({parkedDrafts.length})</span>
            </button>
            <button
              type="button"
              data-testid="counter-drawer-summary-toggle"
              onClick={() => {
                setShowDrawerSummary((v) => !v);
                void loadPosShiftSummary();
              }}
              className="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1"
            >
              <Banknote className="w-3.5 h-3.5 text-emerald-600" />
              <span>ملخص الدرج والوردية</span>
            </button>
          </div>
        </div>

        {/* Drawer / Shift Summary Hook Panel */}
        {showDrawerSummary && (
          <div
            data-testid="counter-drawer-summary-panel"
            className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex flex-wrap items-center gap-4 text-[11px] font-bold">
              <span>
                فواتير الجلسة: <strong className="font-mono">{drawerStats.invoicesCount}</strong>
              </span>
              <span className="text-emerald-700 dark:text-emerald-300">
                نقد محصل:{" "}
                <strong className="font-mono">
                  {formatMoney(drawerStats.cashCollected, drawerStats.currency)}
                </strong>
              </span>
              <span className="text-rose-700 dark:text-rose-300">
                آجل:{" "}
                <strong className="font-mono">
                  {formatMoney(drawerStats.creditIssued, drawerStats.currency)}
                </strong>
              </span>
              <span className="text-indigo-700 dark:text-indigo-300">
                الباقي المصروف:{" "}
                <strong className="font-mono">
                  {formatMoney(drawerStats.changeGiven, drawerStats.currency)}
                </strong>
              </span>
              {activePosShift && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-200 font-mono">
                  وردية مفتوحة: {activePosShift.shiftNumber} ({activePosShift.registerCode}) ·
                  المتوقع: {formatMoney(activePosShift.expectedCashBase, drawerStats.currency)}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={printDrawerSummaryThermal}
              className="px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 font-extrabold inline-flex items-center gap-1"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>طباعة X-Summary (80mm)</span>
            </button>
          </div>
        )}

        {/* Parked Server Drafts Panel */}
        {showDraftsDrawer && (
          <div
            data-testid="counter-parked-drafts-panel"
            className="p-3 rounded-xl bg-amber-50/50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="font-black text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                <FileText className="w-4 h-4" />
                <span>المسودات المعلقة على مستوى المنشأة (بدون قيد محاسبي حتى الترحيل)</span>
              </div>
              <button
                type="button"
                onClick={() => void loadParkedDrafts()}
                disabled={loadingDrafts}
                className="px-2 py-1 rounded-lg border border-amber-300 dark:border-amber-700 font-bold inline-flex items-center gap-1"
              >
                <RefreshCw className={`w-3 h-3 ${loadingDrafts ? "animate-spin" : ""}`} />
                <span>تحديث</span>
              </button>
            </div>
            {parkedDrafts.length === 0 ? (
              <div className="text-[11px] text-slate-500 py-2">
                لا توجد مسودات معلقة حالياً. يمكنك حفظ أي تذكرة كمسودة مع خيار حجز مخزون مبدئي.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {parkedDrafts.map((d) => (
                  <div
                    key={d.id}
                    className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-black flex flex-wrap items-center gap-1.5">
                        <span>{d.ticketLabel}</span>
                        <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                          {d.invoiceNumber}
                        </span>
                        {d.softHold.enabled && !d.softHold.releasedAt && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200 font-bold">
                            {formatHoldRemaining(d.softHold.expiresAt)}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {d.customerName} · {d.lines.length} أصناف ·{" "}
                        <strong className="font-mono text-slate-800 dark:text-slate-200">
                          {formatMoney(d.totalAmount, d.currency)}
                        </strong>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleResumeParkedDraft(d)}
                        className="px-2.5 py-1 rounded-lg accent-bg font-extrabold"
                      >
                        استئناف
                      </button>
                      {d.softHold.enabled && !d.softHold.releasedAt && (
                        <button
                          type="button"
                          onClick={() => void handleReleaseDraftHold(d.id)}
                          title="فك الحجز المبدئي للمخزون"
                          className="px-2 py-1 rounded-lg border border-amber-400 text-amber-800 dark:text-amber-300 font-bold inline-flex items-center gap-1"
                        >
                          <LockOpen className="w-3 h-3" />
                          <span>فك الحجز</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDeleteParkedDraft(d.id)}
                        aria-label={`حذف المسودة ${d.invoiceNumber}`}
                        className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Post-Invoice Print / Thermal 80mm / A4 PDF / WhatsApp Action Card */}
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
            {postedSummary.tenderedCash !== null && (
              <span className="text-indigo-700 dark:text-indigo-300">
                المستلم: {formatMoney(postedSummary.tenderedCash, postedSummary.currency)} ·
                الباقي: {formatMoney(postedSummary.changeDue, postedSummary.currency)}
              </span>
            )}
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
              onClick={() => printDirectInvoice(postedSummary, "THERMAL_80MM")}
              className="px-3.5 py-1.5 rounded-xl accent-bg font-extrabold inline-flex items-center gap-1.5"
            >
              <Receipt className="w-3.5 h-3.5" />
              <span>إيصال نقدي حراري (80mm)</span>
            </button>
            <button
              type="button"
              onClick={() => printDirectInvoice(postedSummary, "A4_PORTRAIT")}
              className="px-3.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-extrabold inline-flex items-center gap-1.5"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>طباعة فاتورة A4 PDF</span>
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
        {/* Left/Main 2 Columns: Customer + Full-Catalog Type-Ahead & Barcode Lines */}
        <div className="lg:col-span-2 space-y-4">
          {/* 1) Customer Selector & Create */}
          <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-black text-sm flex items-center gap-1.5">
                <ShoppingBag className="w-4 h-4 text-emerald-600" />
                <span>العميل وحساب الأستاذ العام (112190xxx) — {activeTicket.label}</span>
                {activeTicket.draftNumber && (
                  <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200">
                    مسودة: {activeTicket.draftNumber}
                  </span>
                )}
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
                  value={activeTicket.customerSearch}
                  onChange={(e) =>
                    patchActiveTicket((prev) => ({ ...prev, customerSearch: e.target.value }))
                  }
                  placeholder="بحث باسم العميل أو الجوال أو COA..."
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent pr-8 pl-3 py-2"
                />
              </div>
              <select
                id={`${formUid}-cust-select`}
                aria-label="اختيار العميل"
                data-testid="direct-composer-customer-select"
                value={activeTicket.selectedCustomerId}
                onChange={(e) =>
                  patchActiveTicket((prev) => ({ ...prev, selectedCustomerId: e.target.value }))
                }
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
                      <span>عميل مباشر</span>
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-3 font-mono">
                  <span>
                    الحد الائتماني:{" "}
                    <strong>{formatMoney(selectedCustomer.creditLimit, activeTicket.currency)}</strong>
                  </span>
                  <span className="text-rose-600 dark:text-rose-400">
                    المتبقي الحالي:{" "}
                    <strong>{formatMoney(selectedCustomer.totalReceivable, activeTicket.currency)}</strong>
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* 2) Barcode Scanner & Full-Catalog Instant Type-Ahead Line Builder */}
          <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-black text-sm flex items-center gap-1.5">
                <Package className="w-4 h-4 text-emerald-600" />
                <span>أصناف الفاتورة (بحث فوري في كامل الكتالوج + باركود + وحدات كرتون وحبة)</span>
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
                  onClick={() => {
                    const defaultManualUom =
                      tenantUnits.find((u) => u.code === "CARTON") ||
                      tenantUnits.find((u) => u.code !== "OTHER") || {
                        id: null,
                        code: "CARTON",
                        nameAr: "كرتون",
                      };
                    patchActiveTicket((prev) => ({
                      ...prev,
                      lines: [
                        ...prev.lines,
                        {
                          key: newLineKey(),
                          itemId: null,
                          sku: "",
                          description: "",
                          unitId: defaultManualUom.id,
                          unitCode: defaultManualUom.code,
                          unitLabel: defaultManualUom.nameAr,
                          customUnitLabel: "",
                          baseUnitLabel: "وحدة",
                          factorToBase: 1,
                          quantity: 1,
                          unitPrice: 0,
                          listUnitPrice: null,
                          priceOverridden: false,
                          priceOverrideReason: "",
                          warehouseId: prev.warehouseId || null,
                          availableBaseQty: null,
                          unitOptions: [],
                        },
                      ],
                    }));
                  }}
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
                warehouseId={activeTicket.warehouseId || null}
                compact
                duplicateDebounceMs={450}
                onResolved={handleBarcodeResolved}
                onNotFound={(code) => setUnknownBarcode(code)}
                onToast={onToast}
              />
            )}

            {/* Full-Catalog Instant Type-Ahead Combobox */}
            <div ref={typeaheadContainerRef} className="relative space-y-1.5">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2" />
                <input
                  id={`${formUid}-item-search`}
                  data-testid="direct-catalog-typeahead-input"
                  type="text"
                  role="combobox"
                  aria-expanded={typeaheadOpen}
                  aria-controls={`${formUid}-typeahead-listbox`}
                  aria-autocomplete="list"
                  value={itemSearch}
                  onFocus={() => setTypeaheadOpen(true)}
                  onChange={(e) => {
                    setItemSearch(e.target.value);
                    setTypeaheadOpen(true);
                  }}
                  onKeyDown={handleTypeaheadKeyDown}
                  placeholder="اكتب حرفاً واحداً على الأقل للبحث الفوري في كامل الكتالوج (اسم عربي/إنجليزي، SKU، باركود، علامة، وسم)..."
                  className="w-full rounded-xl border border-emerald-400/70 dark:border-emerald-700 bg-transparent pr-8 pl-9 py-2 font-bold"
                />
                {typeaheadLoading && (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-600 absolute left-2.5 top-1/2 -translate-y-1/2" />
                )}
              </div>

              {typeaheadOpen && (
                <div
                  id={`${formUid}-typeahead-listbox`}
                  role="listbox"
                  ref={typeaheadListRef}
                  data-testid="direct-catalog-typeahead-dropdown"
                  className="z-30 max-h-72 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl divide-y divide-slate-100 dark:divide-slate-800"
                >
                  <div className="sticky top-0 z-10 px-3 py-1.5 bg-slate-50 dark:bg-slate-800/95 text-[10px] font-bold text-slate-500 flex items-center justify-between gap-2">
                    <span>
                      {typeaheadLoading
                        ? "جاري البحث الفوري..."
                        : `عرض ${typeaheadResults.length} من أصل ${fmtNum(typeaheadMeta.totalMatches)} مطابقة (الكتالوج: ${fmtNum(typeaheadMeta.totalCatalogCount)} صنف)`}
                    </span>
                    <span className="font-mono text-[10px]">↑↓ للتنقل • Enter للإضافة</span>
                  </div>

                  {!typeaheadLoading && typeaheadResults.length === 0 ? (
                    <div className="p-4 text-center text-slate-500">
                      لا توجد أصناف مطابقة لعبارة البحث ({itemSearch || "الكتالوج"}).
                    </div>
                  ) : (
                    typeaheadResults.map((it, idx) => {
                      const isActive = idx === highlightedIdx;
                      const outOfStock = Number(it.availableBaseQty || 0) <= 0;
                      return (
                        <div
                          key={it.id}
                          role="option"
                          aria-selected={isActive}
                          data-typeahead-idx={idx}
                          onMouseEnter={() => setHighlightedIdx(idx)}
                          onClick={() => {
                            addTypeaheadItemToLines(it);
                            setItemSearch("");
                            setTypeaheadOpen(false);
                          }}
                          className={`px-3 py-2 cursor-pointer transition space-y-1 ${
                            isActive
                              ? "bg-emerald-50 dark:bg-emerald-950/45"
                              : "hover:bg-slate-50 dark:hover:bg-slate-800/50"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-black text-slate-900 dark:text-slate-100 truncate">
                                {it.nameAr}
                                {it.brand ? (
                                  <span className="mr-1.5 text-[10px] font-bold text-slate-500">
                                    · {it.brand}
                                  </span>
                                ) : null}
                              </div>
                              <div className="text-[10px] text-slate-500 font-mono flex flex-wrap items-center gap-1.5">
                                <span>{it.sku}</span>
                                {it.barcode && <span>• {it.barcode}</span>}
                                {it.barcodeAliases.length > 0 && (
                                  <span className="text-indigo-600 dark:text-indigo-300">
                                    +{it.barcodeAliases.length} بديل
                                  </span>
                                )}
                              </div>
                            </div>
                            <span
                              className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-mono font-extrabold ${
                                outOfStock
                                  ? "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200"
                                  : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200"
                              }`}
                            >
                              متاح: {fmtNum(it.availableBaseQty)} {it.baseUnit?.nameAr || "حبة"}
                            </span>
                          </div>

                          {/* Multi-Unit Tier Badges (كرتون / حبة) */}
                          <div className="flex flex-wrap items-center gap-1.5">
                            {(it.unitTiers || []).slice(0, 4).map((tier: CatalogTypeaheadUnitTier) => (
                              <button
                                key={`${it.id}-${tier.unitCode}-${tier.conversionId || "base"}`}
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  addTypeaheadItemToLines(it, tier.unitCode);
                                  setItemSearch("");
                                  setTypeaheadOpen(false);
                                }}
                                className="px-2 py-0.5 rounded-lg border border-emerald-300/80 dark:border-emerald-800 bg-white dark:bg-slate-900 hover:bg-emerald-600 hover:text-white text-[10px] font-bold inline-flex items-center gap-1 transition"
                              >
                                <span>{tier.unitLabel}</span>
                                {tier.multiplierToBase > 1 && (
                                  <span className="font-mono opacity-80">×{tier.multiplierToBase}</span>
                                )}
                                <span className="font-mono font-black">
                                  {fmtNum(tier.unitPrice)} {activeTicket.currency}
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            {activeTicket.lines.length === 0 ? (
              <div className="p-6 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-center text-slate-500">
                امسح الباركود أو اكتب حرفاً واحداً في مربع البحث أعلاه لإضافة أصناف إلى {activeTicket.label}.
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
                    {activeTicket.lines.map((line: ComposerLine) => {
                      const isOverridden =
                        line.listUnitPrice !== null &&
                        line.listUnitPrice > 0 &&
                        Math.abs(line.unitPrice - line.listUnitPrice) > 0.005;
                      const stockStatus = computeLineStockStatus(line);
                      const baseUnitLabel = resolveLineBaseUnitLabel(line);
                      const effUnitLabel = resolveEffectiveLineUnitLabel(line);
                      const quickToggleTarget = resolveBulkPartialToggleTarget(line);
                      const itemOptionCodes = new Set(
                        line.unitOptions.map((u) => u.unitCode.toUpperCase())
                      );
                      const extraTenantUnits = tenantUnits.filter(
                        (u) => u.code !== "OTHER" && !itemOptionCodes.has(u.code.toUpperCase())
                      );
                      const isKnownInSelect =
                        line.unitCode === "OTHER" ||
                        itemOptionCodes.has(line.unitCode.toUpperCase()) ||
                        extraTenantUnits.some(
                          (u) => u.code.toUpperCase() === line.unitCode.toUpperCase()
                        );
                      return (
                        <tr key={line.key} className="align-top">
                          <td className="p-1.5 min-w-[170px]">
                            <input
                              type="text"
                              value={line.description}
                              onChange={(e) =>
                                patchActiveTicket((prev) => ({
                                  ...prev,
                                  lines: prev.lines.map((l) =>
                                    l.key === line.key ? { ...l, description: e.target.value } : l
                                  ),
                                }))
                              }
                              placeholder="وصف الصنف"
                              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-bold"
                            />
                            <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-500 font-mono mt-0.5">
                              {line.sku && <span>{line.sku}</span>}
                              {line.availableBaseQty !== null && (
                                <span
                                  className={
                                    stockStatus.exceedsStock
                                      ? "text-rose-600 dark:text-rose-400 font-extrabold"
                                      : ""
                                  }
                                >
                                  متاح:{" "}
                                  {stockStatus.availableInCurrentUnit !== null &&
                                  line.factorToBase !== 1
                                    ? `${fmtNum(stockStatus.availableInCurrentUnit)} ${effUnitLabel} (${fmtNum(line.availableBaseQty)} ${baseUnitLabel})`
                                    : `${fmtNum(line.availableBaseQty)} ${baseUnitLabel}`}
                                </span>
                              )}
                              {isOverridden && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200 font-sans font-bold">
                                  تعديل سعر (الأصلي: {fmtNum(line.listUnitPrice || 0)})
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="p-1.5 min-w-[148px]">
                            <div className="space-y-1">
                              <select
                                aria-label="وحدة الصنف"
                                data-testid={`line-unit-select-${line.key}`}
                                value={isKnownInSelect ? line.unitCode.toUpperCase() : "OTHER"}
                                onChange={(e) => {
                                  const nextVal = e.target.value;
                                  patchActiveTicket((prev) => ({
                                    ...prev,
                                    lines: prev.lines.map((l) =>
                                      l.key === line.key
                                        ? applyUnitSelectionToLine(l, nextVal, tenantUnits)
                                        : l
                                    ),
                                  }));
                                }}
                                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-bold text-[11px]"
                              >
                                {line.unitOptions.length > 0 && (
                                  <optgroup label="وحدات الصنف">
                                    {line.unitOptions.map((u) => (
                                      <option key={`item-${u.unitCode}`} value={u.unitCode.toUpperCase()}>
                                        {u.unitLabel}
                                        {u.factorToBase > 1 ? ` (×${u.factorToBase})` : ""}
                                      </option>
                                    ))}
                                  </optgroup>
                                )}
                                <optgroup
                                  label={
                                    line.unitOptions.length > 0
                                      ? "دليل وحدات المنشأة"
                                      : "وحدات القياس التجارية"
                                  }
                                >
                                  {extraTenantUnits.map((u) => (
                                    <option key={`uom-${u.code}`} value={u.code.toUpperCase()}>
                                      {u.nameAr}
                                    </option>
                                  ))}
                                </optgroup>
                                <option value="OTHER">+ أخرى / مخصص</option>
                              </select>

                              {/* One-tap Bulk <-> Partial Quick Switch for catalog items with 2+ tiers */}
                              {quickToggleTarget && (
                                <button
                                  type="button"
                                  data-testid={`line-unit-quick-toggle-${line.key}`}
                                  onClick={() =>
                                    patchActiveTicket((prev) => ({
                                      ...prev,
                                      lines: prev.lines.map((l) =>
                                        l.key === line.key
                                          ? applyUnitSelectionToLine(
                                              l,
                                              quickToggleTarget.unitCode,
                                              tenantUnits
                                            )
                                          : l
                                      ),
                                    }))
                                  }
                                  className="w-full px-2 py-0.5 rounded-md border border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200 text-[10px] font-extrabold inline-flex items-center justify-center gap-1 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition"
                                >
                                  <ArrowLeftRight className="w-3 h-3 shrink-0" />
                                  <span>
                                    تبديل إلى {quickToggleTarget.unitLabel}
                                    {quickToggleTarget.factorToBase > 1
                                      ? ` (×${quickToggleTarget.factorToBase})`
                                      : ""}
                                  </span>
                                </button>
                              )}

                              {/* Inline Custom Unit Editor for OTHER / مخصص */}
                              {line.unitCode === "OTHER" && (
                                <div
                                  data-testid={`line-custom-unit-box-${line.key}`}
                                  className="p-2 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50/40 dark:bg-emerald-950/25 space-y-1.5"
                                >
                                  <input
                                    type="text"
                                    data-testid={`line-custom-unit-input-${line.key}`}
                                    value={line.customUnitLabel || ""}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      patchActiveTicket((prev) => ({
                                        ...prev,
                                        lines: prev.lines.map((l) =>
                                          l.key === line.key
                                            ? {
                                                ...l,
                                                customUnitLabel: val,
                                                unitLabel: val.trim() || "وحدة مخصصة",
                                              }
                                            : l
                                        ),
                                      }));
                                    }}
                                    placeholder="اسم الوحدة (مثال: بكت 6 حبات)"
                                    className="w-full rounded-md border border-emerald-400 dark:border-emerald-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] font-bold"
                                  />
                                  {line.itemId && (
                                    <div className="flex items-center gap-1.5">
                                      <span className="text-[10px] font-bold text-slate-600 dark:text-slate-300 shrink-0">
                                        × {baseUnitLabel}:
                                      </span>
                                      <input
                                        type="number"
                                        min="0.0001"
                                        step="any"
                                        data-testid={`line-custom-factor-input-${line.key}`}
                                        value={line.factorToBase}
                                        onChange={(e) => {
                                          const nextFactor = Math.max(
                                            0.0001,
                                            Number(e.target.value) || 1
                                          );
                                          const basePrice = resolveLineBasePartialPrice(line);
                                          const scaledPrice =
                                            Math.round(basePrice * nextFactor * 100) / 100;
                                          patchActiveTicket((prev) => ({
                                            ...prev,
                                            lines: prev.lines.map((l) =>
                                              l.key === line.key
                                                ? {
                                                    ...l,
                                                    factorToBase: nextFactor,
                                                    unitPrice: scaledPrice,
                                                    listUnitPrice: scaledPrice,
                                                    priceOverridden: false,
                                                  }
                                                : l
                                            ),
                                          }));
                                        }}
                                        className="w-16 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-0.5 font-mono font-bold text-[11px] text-center"
                                      />
                                    </div>
                                  )}
                                  <div className="flex items-center justify-between gap-1.5 pt-0.5">
                                    <label className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-800 dark:text-emerald-300 cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={Boolean(saveUnitToDirByLine[line.key])}
                                        onChange={(e) =>
                                          setSaveUnitToDirByLine((prev) => ({
                                            ...prev,
                                            [line.key]: e.target.checked,
                                          }))
                                        }
                                      />
                                      <span>حفظ في دليل الوحدات</span>
                                    </label>
                                    {Boolean(saveUnitToDirByLine[line.key]) && (
                                      <button
                                        type="button"
                                        disabled={
                                          savingUomLineKey === line.key ||
                                          !(line.customUnitLabel || "").trim()
                                        }
                                        onClick={() => void handleSaveCustomUnitToDirectory(line)}
                                        className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-extrabold inline-flex items-center gap-0.5 disabled:opacity-50"
                                      >
                                        <Save className="w-2.5 h-2.5" />
                                        <span>{savingUomLineKey === line.key ? "..." : "حفظ"}</span>
                                      </button>
                                    )}
                                  </div>
                                </div>
                              )}
                            </div>
                          </td>
                          <td className="p-1.5 w-24">
                            <input
                              type="number"
                              min="0.01"
                              step="any"
                              value={line.quantity}
                              onChange={(e) =>
                                patchActiveTicket((prev) => ({
                                  ...prev,
                                  lines: prev.lines.map((l) =>
                                    l.key === line.key
                                      ? { ...l, quantity: Math.max(0, Number(e.target.value) || 0) }
                                      : l
                                  ),
                                }))
                              }
                              className={`w-20 rounded-lg border bg-transparent px-2 py-1 font-mono font-bold text-center ${
                                stockStatus.exceedsStock
                                  ? "border-rose-500 text-rose-700 dark:text-rose-300"
                                  : "border-slate-300 dark:border-slate-700"
                              }`}
                            />
                            {(line.itemId || line.factorToBase !== 1) && (
                              <div
                                data-testid={`line-base-qty-hint-${line.key}`}
                                className="text-[10px] text-slate-500 font-mono mt-0.5"
                              >
                                = {fmtNum(stockStatus.requiredBaseQty)} {baseUnitLabel}
                              </div>
                            )}
                            {stockStatus.exceedsStock && (
                              <div
                                data-testid={`line-stock-warning-${line.key}`}
                                className="text-[10px] text-rose-600 dark:text-rose-400 font-bold mt-0.5"
                              >
                                ⚠️ يتجاوز المتاح ({fmtNum(line.availableBaseQty || 0)} {baseUnitLabel})
                              </div>
                            )}
                          </td>
                          <td className="p-1.5 w-28">
                            <input
                              type="number"
                              min="0"
                              step="any"
                              value={line.unitPrice}
                              onChange={(e) => {
                                const nextP = Math.max(0, Number(e.target.value) || 0);
                                patchActiveTicket((prev) => ({
                                  ...prev,
                                  lines: prev.lines.map((l) =>
                                    l.key === line.key
                                      ? {
                                          ...l,
                                          unitPrice: nextP,
                                          priceOverridden:
                                            l.listUnitPrice !== null &&
                                            l.listUnitPrice > 0 &&
                                            Math.abs(nextP - l.listUnitPrice) > 0.005,
                                        }
                                      : l
                                  ),
                                }));
                              }}
                              className={`w-28 rounded-lg border bg-transparent px-2 py-1 font-mono font-bold text-center ${
                                isOverridden
                                  ? "border-amber-400 dark:border-amber-600"
                                  : "border-slate-300 dark:border-slate-700"
                              }`}
                            />
                          </td>
                          <td className="p-1.5 font-mono font-black text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
                            {fmtNum(line.quantity * line.unitPrice)}
                          </td>
                          <td className="p-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                patchActiveTicket((prev) => ({
                                  ...prev,
                                  lines: prev.lines.filter((l) => l.key !== line.key),
                                }))
                              }
                              className="p-1 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                              aria-label="حذف السطر"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Warehouse, Soft Hold, Settlement, Tendered Cash & Post */}
        <div className="space-y-4">
          <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="font-black text-sm flex items-center gap-1.5">
              <WarehouseIcon className="w-4 h-4 text-emerald-600" />
              <span>المستودع والتسليم والحجز المبدئي</span>
            </div>

            <div>
              <label htmlFor={`${formUid}-wh`} className="block font-bold mb-1">
                المستودع
              </label>
              <select
                id={`${formUid}-wh`}
                value={activeTicket.warehouseId}
                onChange={(e) =>
                  patchActiveTicket((prev) => ({ ...prev, warehouseId: e.target.value }))
                }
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
                  onClick={() =>
                    patchActiveTicket((prev) => ({
                      ...prev,
                      fulfillmentMode: "DIRECT_COUNTER_DISPATCH",
                    }))
                  }
                  className={`p-2.5 rounded-xl border text-right transition ${
                    activeTicket.fulfillmentMode === "DIRECT_COUNTER_DISPATCH"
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
                  onClick={() =>
                    patchActiveTicket((prev) => ({
                      ...prev,
                      fulfillmentMode: "QUEUE_OUTBOUND_PICK",
                    }))
                  }
                  className={`p-2.5 rounded-xl border text-right transition ${
                    activeTicket.fulfillmentMode === "QUEUE_OUTBOUND_PICK"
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

            {/* Optional Draft Soft Stock Hold TTL */}
            <div className="p-2.5 rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/40 dark:bg-amber-950/20 space-y-1.5">
              <label className="flex items-center justify-between gap-2 font-bold cursor-pointer">
                <span className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={activeTicket.softHoldEnabled}
                    onChange={(e) =>
                      patchActiveTicket((prev) => ({
                        ...prev,
                        softHoldEnabled: e.target.checked,
                      }))
                    }
                  />
                  <span>حجز مبدئي للمخزون عند حفظ المسودة</span>
                </span>
                {activeTicket.softHoldEnabled && (
                  <select
                    aria-label="مدة الحجز المبدئي"
                    value={activeTicket.softHoldTtlMinutes}
                    onChange={(e) =>
                      patchActiveTicket((prev) => ({
                        ...prev,
                        softHoldTtlMinutes: Number(e.target.value) || 30,
                      }))
                    }
                    className="rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 px-2 py-0.5 text-[11px] font-bold"
                  >
                    <option value={15}>15 دقيقة</option>
                    <option value={30}>30 دقيقة</option>
                    <option value={60}>60 دقيقة</option>
                    <option value={120}>ساعتان</option>
                  </select>
                )}
              </label>
              {activeTicket.softHoldExpiresAt && activeTicket.softHoldEnabled && (
                <div className="text-[10px] text-amber-800 dark:text-amber-200 font-bold flex items-center justify-between">
                  <span>{formatHoldRemaining(activeTicket.softHoldExpiresAt)}</span>
                  {activeTicket.serverDraftId && (
                    <button
                      type="button"
                      onClick={() => void handleReleaseDraftHold(activeTicket.serverDraftId!)}
                      className="underline"
                    >
                      فك الحجز الآن
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="card-surface rounded-2xl p-4 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="font-black text-sm flex items-center gap-1.5">
              <Wallet className="w-4 h-4 text-emerald-600" />
              <span>التحصيل النقدي والتسوية المالية</span>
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
                  onClick={() =>
                    patchActiveTicket((prev) => ({ ...prev, settlementMode: opt.id }))
                  }
                  className={`py-2 px-2 rounded-xl font-extrabold border text-[11px] transition ${
                    activeTicket.settlementMode === opt.id
                      ? "accent-bg border-transparent shadow-sm"
                      : "border-slate-300 dark:border-slate-700"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {activeTicket.settlementMode === "SPLIT" && (
              <div>
                <label htmlFor={`${formUid}-split-paid`} className="block font-bold mb-1">
                  المبلغ المحصل نقداً الآن ({activeTicket.currency})
                </label>
                <input
                  id={`${formUid}-split-paid`}
                  type="number"
                  min="0"
                  max={invoiceTotal}
                  step="any"
                  value={activeTicket.splitPaidInput}
                  onChange={(e) =>
                    patchActiveTicket((prev) => ({ ...prev, splitPaidInput: e.target.value }))
                  }
                  placeholder="0"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono font-bold"
                />
              </div>
            )}

            {/* Tendered Cash & Change Calculator */}
            {effectivePaidNow > 0 && (
              <div className="p-2.5 rounded-xl bg-emerald-50/50 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800/70 space-y-2">
                <label htmlFor={`${formUid}-tendered`} className="block font-bold text-emerald-900 dark:text-emerald-200">
                  المبلغ المستلم من العميل — حساب الباقي ({activeTicket.currency})
                </label>
                <input
                  id={`${formUid}-tendered`}
                  data-testid="direct-tendered-cash-input"
                  type="number"
                  min="0"
                  step="any"
                  value={activeTicket.tenderedCashInput}
                  onChange={(e) =>
                    patchActiveTicket((prev) => ({ ...prev, tenderedCashInput: e.target.value }))
                  }
                  placeholder={`مطابق: ${fmtNum(effectivePaidNow)}`}
                  className="w-full rounded-xl border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 px-3 py-1.5 font-mono font-black"
                />
                <div className="flex flex-wrap gap-1">
                  {[
                    { label: "مطابق", val: effectivePaidNow },
                    { label: "+1,000", val: Math.ceil(effectivePaidNow / 1000) * 1000 },
                    { label: "+5,000", val: Math.ceil(effectivePaidNow / 5000) * 5000 },
                    { label: "+10,000", val: Math.ceil(effectivePaidNow / 10000) * 10000 },
                  ].map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      onClick={() =>
                        patchActiveTicket((prev) => ({
                          ...prev,
                          tenderedCashInput: String(chip.val),
                        }))
                      }
                      className="px-2 py-0.5 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 text-[10px] font-bold hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
                {tenderedCashNumber !== null && (
                  <div
                    className={`flex justify-between font-black text-xs pt-0.5 ${
                      cashShortfall
                        ? "text-rose-600 dark:text-rose-400"
                        : "text-emerald-800 dark:text-emerald-300"
                    }`}
                  >
                    <span>{cashShortfall ? "العجز النقدي:" : "الباقي للعميل:"}</span>
                    <span className="font-mono" data-testid="direct-change-due-value">
                      {formatMoney(
                        cashShortfall
                          ? Math.round((effectivePaidNow - tenderedCashNumber) * 100) / 100
                          : changeDue,
                        activeTicket.currency
                      )}
                    </span>
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor={`${formUid}-treasury`} className="block font-bold mb-1">
                  الخزينة / البنك
                </label>
                <select
                  id={`${formUid}-treasury`}
                  value={activeTicket.treasuryAccountId}
                  onChange={(e) =>
                    patchActiveTicket((prev) => ({ ...prev, treasuryAccountId: e.target.value }))
                  }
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
                  value={activeTicket.currency}
                  onChange={(e) =>
                    patchActiveTicket((prev) => ({
                      ...prev,
                      currency: e.target.value as "YER" | "SAR" | "USD",
                    }))
                  }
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
                value={activeTicket.saleDate}
                onChange={(nextDate) =>
                  patchActiveTicket((prev) => ({ ...prev, saleDate: nextDate }))
                }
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
                value={activeTicket.notes}
                onChange={(e) =>
                  patchActiveTicket((prev) => ({ ...prev, notes: e.target.value }))
                }
                placeholder="ملاحظات اختيارية..."
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
              />
            </div>

            {/* Totals Summary */}
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 space-y-1.5 font-bold">
              <div className="flex justify-between">
                <span>الإجمالي:</span>
                <span className="font-mono font-black text-sm">
                  {formatMoney(invoiceTotal, activeTicket.currency)}
                </span>
              </div>
              <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
                <span>المدفوع نقداً (سند قبض واحد):</span>
                <span className="font-mono">
                  {formatMoney(effectivePaidNow, activeTicket.currency)}
                </span>
              </div>
              <div className="flex justify-between text-rose-700 dark:text-rose-400">
                <span>المتبقي آجل (ذمم عملاء):</span>
                <span className="font-mono">
                  {formatMoney(effectiveBalanceDue, activeTicket.currency)}
                </span>
              </div>
              {overriddenLines.length > 0 && (
                <div className="text-[10px] text-amber-700 dark:text-amber-300 pt-1 border-t border-slate-200 dark:border-slate-700">
                  ⚠️ يوجد {overriddenLines.length} بند بسعر معدل يدوياً — سيُوثَّق تلقائياً في سجل التدقيق
                </div>
              )}
            </div>

            {creditLimitExceeded && (
              <div className="p-3 rounded-xl border border-rose-300 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 space-y-1.5 text-[11px]">
                <div className="font-black flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>تجاوز حد الائتمان المسموح</span>
                </div>
                <div>
                  الرصيد بعد الفاتورة ({formatMoney(projectedReceivable, activeTicket.currency)}) يتجاوز الحد
                  الائتماني ({formatMoney(selectedCustomer?.creditLimit || 0, activeTicket.currency)}).
                </div>
                {canOverrideCredit && (
                  <div className="space-y-1.5 pt-1">
                    <label className="inline-flex items-center gap-1.5 font-bold cursor-pointer">
                      <input
                        type="checkbox"
                        checked={activeTicket.overrideCreditLimit}
                        onChange={(e) =>
                          patchActiveTicket((prev) => ({
                            ...prev,
                            overrideCreditLimit: e.target.checked,
                          }))
                        }
                      />
                      <span>تجاوز حد الائتمان بصلاحية المدير / رئيس الحسابات</span>
                    </label>
                    {activeTicket.overrideCreditLimit && (
                      <input
                        type="text"
                        value={activeTicket.creditOverrideReason}
                        onChange={(e) =>
                          patchActiveTicket((prev) => ({
                            ...prev,
                            creditOverrideReason: e.target.value,
                          }))
                        }
                        placeholder="سبب تجاوز حد الائتمان (يوثّق في سجل التدقيق)..."
                        className="w-full rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px]"
                      />
                    )}
                  </div>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={
                readOnly ||
                submitting ||
                activeTicket.lines.length === 0 ||
                !selectedCustomer ||
                cashShortfall
              }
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

            {/* Draft Preview Print Strip */}
            {activeTicket.lines.length > 0 && (
              <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => printCurrentTicketPreview("THERMAL_80MM")}
                  className="py-1.5 px-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold text-[11px] inline-flex items-center justify-center gap-1"
                >
                  <Receipt className="w-3.5 h-3.5" />
                  <span>معاينة حراري 80mm</span>
                </button>
                <button
                  type="button"
                  onClick={() => printCurrentTicketPreview("A4_PORTRAIT")}
                  className="py-1.5 px-2 rounded-xl border border-slate-300 dark:border-slate-700 font-bold text-[11px] inline-flex items-center justify-center gap-1"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>معاينة A4 PDF</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}
