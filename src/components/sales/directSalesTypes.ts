import type { DirectSalesFulfillmentMode } from "@/lib/accounting/ledgerService";
import type {
  CatalogTypeaheadItem,
  CatalogTypeaheadUnitTier,
} from "@/lib/catalog/catalogSearchEngine";

import {
  COMMERCIAL_DEFAULT_UNIT_OPTIONS,
  getSectorUnitOptions,
} from "@/lib/sectorTerminology";
import {
  normalizeLinePricingMode,
  resolveLineAmountPricing,
  type LinePricingMode,
} from "@/lib/sales/amountPricingEngine";

export type { LinePricingMode };

export interface TenantUnitOfMeasureOption {
  id: string | null;
  code: string;
  nameAr: string;
  nameEn?: string;
  isBaseDefault?: boolean;
  isCustom?: boolean;
}

export interface DirectCustomerOption {
  id: string;
  code: string;
  nameAr: string;
  phone: string;
  creditLimit: number;
  pricingTier?: string;
  totalReceivable: number;
  overdueBalance?: number;
  overdueInvoiceCount?: number;
  isWalkInCashGuest?: boolean;
  account?: { id: string; code: string; nameAr: string } | null;
  portalAccount?: {
    id: string;
    status: string;
    email: string;
    phone: string;
  } | null;
}

export interface DirectWarehouseOption {
  id: string;
  code: string;
  nameAr: string;
  isDefault?: boolean;
}

export interface ComposerUnitOption {
  conversionId?: string | null;
  unitId: string;
  unitCode: string;
  unitLabel: string;
  factorToBase: number;
  bulkUnitPrice: number;
  partialUnitPrice: number;
  unitPrice: number;
  isCatalogConversion?: boolean;
  allowPartial?: boolean;
  stepQty?: number;
  minOrderQty?: number;
}

export interface ComposerLine {
  key: string;
  itemId: string | null;
  sku: string;
  description: string;
  unitId: string | null;
  unitCode: string;
  unitLabel: string;
  customUnitLabel?: string;
  baseUnitLabel?: string;
  factorToBase: number;
  pricingMode?: LinePricingMode;
  requestedAmount?: number | null;
  allowPartial?: boolean;
  stepQty?: number;
  minOrderQty?: number;
  quantity: number;
  unitPrice: number;
  listUnitPrice: number | null;
  priceOverridden: boolean;
  priceOverrideReason: string;
  warehouseId: string | null;
  availableBaseQty: number | null;
  unitOptions: ComposerUnitOption[];
}

export interface CounterTicketState {
  id: string;
  label: string;
  serverDraftId: string | null;
  draftNumber: string | null;
  buyerMode: "WALKIN_CASH" | "PERMANENT";
  walkInBuyerName: string;
  walkInBuyerPhone: string;
  selectedCustomerId: string;
  customerSearch: string;
  warehouseId: string;
  fulfillmentMode: DirectSalesFulfillmentMode;
  lines: ComposerLine[];
  settlementMode: "CASH" | "CREDIT" | "SPLIT";
  splitPaidInput: string;
  tenderedCashInput: string;
  treasuryAccountId: string;
  preferredPaymentMethodId?: string | null;
  preferredPaymentMethodLabelAr?: string | null;
  preferredPaymentMethodChannelType?: string | null;
  paymentReference?: string | null;
  currency: "YER" | "SAR" | "USD";
  saleDate: string;
  notes: string;
  overrideCreditLimit: boolean;
  creditOverrideReason: string;
  softHoldEnabled: boolean;
  softHoldTtlMinutes: number;
  softHoldExpiresAt: string | null;
  updatedAt: string;
}

export interface ServerParkedDraft {
  id: string;
  invoiceNumber: string;
  tenantSlug: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  customerAccountCode: string | null;
  customerWasAutoPlaceholder: boolean;
  buyerMode?: "WALKIN_CASH" | "PERMANENT";
  walkInBuyerName?: string;
  walkInBuyerPhone?: string;
  ticketId: string;
  ticketLabel: string;
  date: string;
  currency: string;
  totalAmount: number;
  notes: string;
  warehouseId: string | null;
  fulfillmentMode: DirectSalesFulfillmentMode;
  settlementMode: "CASH" | "CREDIT" | "SPLIT";
  splitPaidInput: string;
  tenderedCash: number | null;
  treasuryAccountId: string;
  preferredPaymentMethodId?: string | null;
  preferredPaymentMethodLabelAr?: string | null;
  preferredPaymentMethodChannelType?: string | null;
  paymentReference?: string | null;
  overrideCreditLimit: boolean;
  creditOverrideReason: string | null;
  softHold: {
    enabled: boolean;
    ttlMinutes: number;
    expiresAt: string | null;
    releasedAt: string | null;
    lines: Array<{ itemId: string; warehouseId: string; qtyBase: number }>;
  };
  lines: Array<{
    key: string;
    itemId: string | null;
    sku: string;
    description: string;
    unitId: string | null;
    unitCode: string;
    unitLabel: string;
    customUnitLabel?: string;
    baseUnitLabel?: string;
    factorToBase: number;
    pricingMode?: LinePricingMode;
    requestedAmount?: number | null;
    quantity: number;
    unitPrice: number;
    listUnitPrice: number | null;
    priceOverridden: boolean;
    priceOverrideReason: string | null;
    warehouseId: string | null;
  }>;
  createdAt: string;
}

export interface PostedDirectInvoiceSummary {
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
  tenderedCash: number | null;
  changeDue: number;
  receiptVoucherNumber: string | null;
  outboundNumber: string | null;
  fulfillmentMode: DirectSalesFulfillmentMode;
  hasCogsJournal: boolean;
  convertedFromDraftNumber?: string | null;
  priceOverridesCount?: number;
  isWalkInCashGuest?: boolean;
  promotedCustomer?: {
    id: string;
    code: string;
    nameAr: string;
    phone: string;
    accountCode: string | null;
    wasAutoPromotedOnCredit: boolean;
    reusedExistingByPhone: boolean;
  } | null;
  lines: Array<{
    description: string;
    sku: string;
    unitLabel: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
}

export interface CounterDrawerSessionStats {
  invoicesCount: number;
  cashCollected: number;
  walkInCashCollected: number;
  permanentCustomerCashCollected: number;
  creditIssued: number;
  changeGiven: number;
  currency: string;
  startedAt: string;
}

export interface ActivePosShiftSummary {
  id: string;
  shiftNumber: string;
  registerCode: string;
  cashierName: string;
  status: string;
  openingFloatBase: number;
  cashSalesBase: number;
  cardSalesBase: number;
  expectedCashBase: number;
  openedAt: string;
}

export function newLineKey(): string {
  return `dl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function newTicketId(): string {
  return `tkt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

export function createEmptyTicket(params: {
  index: number;
  defaultWarehouseId: string;
  defaultTreasuryId: string;
}): CounterTicketState {
  return {
    id: newTicketId(),
    label: `تذكرة #${params.index}`,
    serverDraftId: null,
    draftNumber: null,
    buyerMode: "WALKIN_CASH",
    walkInBuyerName: "",
    walkInBuyerPhone: "",
    selectedCustomerId: "",
    customerSearch: "",
    warehouseId: params.defaultWarehouseId,
    fulfillmentMode: "DIRECT_COUNTER_DISPATCH",
    lines: [],
    settlementMode: "CASH",
    splitPaidInput: "",
    tenderedCashInput: "",
    treasuryAccountId: params.defaultTreasuryId,
    preferredPaymentMethodId: null,
    preferredPaymentMethodLabelAr: null,
    preferredPaymentMethodChannelType: null,
    paymentReference: null,
    currency: "YER",
    saleDate: new Date().toISOString().slice(0, 10),
    notes: "",
    overrideCreditLimit: false,
    creditOverrideReason: "",
    softHoldEnabled: false,
    softHoldTtlMinutes: 30,
    softHoldExpiresAt: null,
    updatedAt: new Date().toISOString(),
  };
}

export function buildUnitOptionsFromTypeahead(
  item: CatalogTypeaheadItem
): ComposerUnitOption[] {
  if (Array.isArray(item.unitTiers) && item.unitTiers.length > 0) {
    return item.unitTiers.map((t: CatalogTypeaheadUnitTier) => ({
      conversionId: t.conversionId,
      unitId: t.unitId,
      unitCode: t.unitCode,
      unitLabel: t.unitLabel,
      factorToBase: Math.max(0.0001, Number(t.multiplierToBase || t.factorToBase || 1)),
      bulkUnitPrice: Number(t.bulkUnitPrice || t.unitPrice || 0),
      partialUnitPrice: Number(t.partialUnitPrice || t.unitPrice || 0),
      unitPrice: Number(
        t.multiplierToBase > 1
          ? t.bulkUnitPrice || t.unitPrice || 0
          : t.partialUnitPrice || t.unitPrice || 0
      ),
      isCatalogConversion: true,
      allowPartial: t.allowPartial !== false,
      stepQty: t.stepQty ?? 1,
      minOrderQty: t.minOrderQty ?? 1,
    }));
  }

  const baseCode = String(item.baseUnit?.code || "PIECE").toUpperCase();
  const baseLabel = item.baseUnit?.nameAr || "حبة";
  const partialPrice = Number(item.retailPrice || item.wholesalePrice || 0);
  return [
    {
      conversionId: null,
      unitId: item.baseUnitId || item.baseUnit?.id || "",
      unitCode: baseCode,
      unitLabel: baseLabel,
      factorToBase: 1,
      bulkUnitPrice: Number(item.wholesalePrice || partialPrice),
      partialUnitPrice: partialPrice,
      unitPrice: partialPrice,
      isCatalogConversion: true,
      allowPartial: item.allowPartial !== false,
      stepQty: item.stepQty ?? 1,
      minOrderQty: item.minOrderQty ?? 1,
    },
  ];
}

/**
 * Merges tenant UnitOfMeasure rows from /api/inventory/uom with COMMERCIAL_DEFAULT_UNIT_OPTIONS,
 * deduplicates by uppercase code, and strictly strips agricultural/Qat units in COMMERCIAL mode.
 */
export function buildCommercialTenantUnitOptions(
  rawUnits: Array<{
    id?: string | null;
    code?: string | null;
    nameAr?: string | null;
    nameEn?: string | null;
    isBaseDefault?: boolean;
    isCustom?: boolean;
  }> = []
): TenantUnitOfMeasureOption[] {
  const mappedInput = [
    ...rawUnits
      .filter((u) => u && String(u.code || "").trim())
      .map((u) => ({
        id: u.id ? String(u.id) : null,
        code: String(u.code || "").trim().toUpperCase(),
        labelAr: String(u.nameAr || u.code || "").trim(),
        labelEn: String(u.nameEn || u.nameAr || u.code || "").trim(),
        isBaseDefault: Boolean(u.isBaseDefault),
        isCustom: Boolean(u.isCustom),
      })),
    ...COMMERCIAL_DEFAULT_UNIT_OPTIONS.map((d) => ({
      id: null as string | null,
      code: d.code,
      labelAr: d.labelAr,
      labelEn: d.labelEn || d.labelAr,
      isBaseDefault: d.code === "PIECE",
      isCustom: false,
    })),
  ];

  const commercial = getSectorUnitOptions(mappedInput, "COMMERCIAL");
  return commercial.map((u) => ({
    id: u.id ?? null,
    code: u.code,
    nameAr: u.code === "OTHER" ? "أخرى / مخصص" : u.labelAr,
    nameEn: u.labelEn,
    isBaseDefault: Boolean(u.isBaseDefault),
    isCustom: Boolean(u.isCustom),
  }));
}

export function resolveEffectiveLineUnitLabel(line: ComposerLine): string {
  if (line.unitCode === "OTHER") {
    return (line.customUnitLabel || "").trim() || line.unitLabel || "وحدة مخصصة";
  }
  return line.unitLabel || line.unitCode || "حبة";
}

export function resolveLineBaseUnitLabel(line: ComposerLine): string {
  if (line.baseUnitLabel && line.baseUnitLabel.trim()) return line.baseUnitLabel.trim();
  const baseOpt = line.unitOptions.find((u) => Math.abs(u.factorToBase - 1) < 0.0001);
  if (baseOpt?.unitLabel) return baseOpt.unitLabel;
  return line.itemId ? "حبة" : "وحدة";
}

export function resolveLineBasePartialPrice(line: ComposerLine): number {
  const baseOpt = line.unitOptions.find((u) => Math.abs(u.factorToBase - 1) < 0.0001);
  if (baseOpt && baseOpt.partialUnitPrice > 0) return baseOpt.partialUnitPrice;
  if (baseOpt && baseOpt.unitPrice > 0) return baseOpt.unitPrice;
  const anyOpt = line.unitOptions[0];
  if (anyOpt && anyOpt.partialUnitPrice > 0) return anyOpt.partialUnitPrice;
  if (anyOpt && anyOpt.unitPrice > 0 && anyOpt.factorToBase > 0) {
    return Math.round((anyOpt.unitPrice / anyOpt.factorToBase) * 100) / 100;
  }
  return line.factorToBase > 0
    ? Math.round((line.unitPrice / line.factorToBase) * 100) / 100
    : line.unitPrice;
}

export function computeLineStockStatus(line: ComposerLine): {
  requiredBaseQty: number;
  availableInCurrentUnit: number | null;
  exceedsStock: boolean;
} {
  const factor = Math.max(0.0001, Number(line.factorToBase) || 1);
  const qty = Math.max(0, Number(line.quantity) || 0);
  const requiredBaseQty = Math.round(qty * factor * 10000) / 10000;
  if (line.availableBaseQty === null || line.availableBaseQty === undefined) {
    return { requiredBaseQty, availableInCurrentUnit: null, exceedsStock: false };
  }
  const availableInCurrentUnit = Math.floor((line.availableBaseQty / factor) * 100) / 100;
  const exceedsStock = Boolean(line.itemId && requiredBaseQty > line.availableBaseQty + 0.0001);
  return { requiredBaseQty, availableInCurrentUnit, exceedsStock };
}

/**
 * Evaluates QTY or AMOUNT pricing for a ComposerLine without mutating catalog unitPrice.
 */
export function evaluateComposerLinePricing(line: ComposerLine) {
  const mode = normalizeLinePricingMode(line.pricingMode);
  const matchedOpt = line.unitOptions.find(
    (u) => u.unitCode.toUpperCase() === line.unitCode.toUpperCase()
  );
  return resolveLineAmountPricing({
    pricingMode: mode,
    unitPrice: line.unitPrice,
    quantity: line.quantity,
    requestedAmount: line.requestedAmount ?? null,
    factorToBase: line.factorToBase,
    allowPartial: line.allowPartial ?? matchedOpt?.allowPartial ?? true,
    stepQty: line.stepQty ?? matchedOpt?.stepQty ?? 1,
    minOrderQty: line.minOrderQty ?? matchedOpt?.minOrderQty ?? 1,
    availableBaseQty: line.availableBaseQty,
  });
}

/**
 * Pure unit-switch state transition used by both the dropdown and the bulk<->partial quick toggle.
 */
export function applyUnitSelectionToLine(
  line: ComposerLine,
  nextUnitCodeRaw: string,
  tenantUnits: TenantUnitOfMeasureOption[]
): ComposerLine {
  const nextCode = String(nextUnitCodeRaw || "").trim().toUpperCase();
  if (!nextCode) return line;

  if (nextCode === "OTHER") {
    const defaultFactor = line.itemId ? Math.max(0.0001, Number(line.factorToBase) || 1) : 1;
    const basePrice = resolveLineBasePartialPrice(line);
    const nextPrice = line.itemId
      ? Math.round(basePrice * defaultFactor * 100) / 100
      : line.unitPrice;
    return {
      ...line,
      unitId: null,
      unitCode: "OTHER",
      unitLabel: (line.customUnitLabel || "").trim() || "وحدة مخصصة",
      customUnitLabel: (line.customUnitLabel || "").trim(),
      factorToBase: defaultFactor,
      unitPrice: nextPrice,
      listUnitPrice: line.itemId ? nextPrice : line.listUnitPrice,
      priceOverridden: false,
    };
  }

  // 1) Prioritize item's own ItemUnitConversion / baseUnit tiers
  const matchedItemOpt = line.unitOptions.find(
    (u) => u.unitCode.toUpperCase() === nextCode
  );
  if (matchedItemOpt) {
    const nextLine: ComposerLine = {
      ...line,
      unitId: matchedItemOpt.unitId || null,
      unitCode: matchedItemOpt.unitCode,
      unitLabel: matchedItemOpt.unitLabel,
      customUnitLabel: "",
      factorToBase: matchedItemOpt.factorToBase,
      unitPrice: matchedItemOpt.unitPrice,
      listUnitPrice: matchedItemOpt.unitPrice,
      allowPartial: matchedItemOpt.allowPartial ?? true,
      stepQty: matchedItemOpt.stepQty ?? 1,
      minOrderQty: matchedItemOpt.minOrderQty ?? 1,
      priceOverridden: false,
    };
    if (normalizeLinePricingMode(nextLine.pricingMode) === "AMOUNT" && (nextLine.requestedAmount || 0) > 0) {
      const calc = evaluateComposerLinePricing(nextLine);
      if (calc.ok) {
        return { ...nextLine, quantity: calc.derivedQty };
      }
    }
    return nextLine;
  }

  // 2) Fallback to tenant UnitOfMeasure directory (commercial-filtered)
  const matchedTenantUom = tenantUnits.find((u) => u.code.toUpperCase() === nextCode);
  if (matchedTenantUom) {
    const nextFactor = 1;
    const basePrice = resolveLineBasePartialPrice(line);
    const nextPrice = line.itemId ? Math.round(basePrice * nextFactor * 100) / 100 : line.unitPrice;
    return {
      ...line,
      unitId: matchedTenantUom.id,
      unitCode: matchedTenantUom.code,
      unitLabel: matchedTenantUom.nameAr,
      customUnitLabel: "",
      factorToBase: nextFactor,
      unitPrice: nextPrice,
      listUnitPrice: line.itemId ? nextPrice : line.listUnitPrice,
      priceOverridden: false,
    };
  }

  return line;
}

/**
 * Returns the quick-toggle counterpart option (bulk <-> partial) for catalog lines with 2+ tiers.
 */
export function resolveBulkPartialToggleTarget(
  line: ComposerLine
): ComposerUnitOption | null {
  if (!line.itemId || line.unitOptions.length < 2) return null;
  const sorted = [...line.unitOptions].sort((a, b) => b.factorToBase - a.factorToBase);
  const bulkOpt = sorted.find((u) => u.factorToBase > 1) || sorted[0];
  const partialOpt =
    sorted.find((u) => Math.abs(u.factorToBase - 1) < 0.0001) || sorted[sorted.length - 1];
  if (!bulkOpt || !partialOpt || bulkOpt.unitCode === partialOpt.unitCode) return null;
  return line.unitCode.toUpperCase() === bulkOpt.unitCode.toUpperCase() ? partialOpt : bulkOpt;
}

export function getTicketsStorageKey(tenantSlug?: string | null): string {
  const clean = String(tenantSlug || "default")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "_");
  return `uas-direct-sales-tickets-v1:${clean}`;
}

export function loadPersistedTickets(
  tenantSlug?: string | null
): { tickets: CounterTicketState[]; activeTicketId: string } | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(getTicketsStorageKey(tenantSlug));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      tickets?: CounterTicketState[];
      activeTicketId?: string;
    };
    if (!Array.isArray(parsed.tickets) || parsed.tickets.length === 0) return null;
    const valid = parsed.tickets
      .filter((t) => t && typeof t.id === "string")
      .map((t) => ({
        ...t,
        buyerMode:
          t.buyerMode === "PERMANENT"
            ? ("PERMANENT" as const)
            : t.buyerMode === "WALKIN_CASH"
              ? ("WALKIN_CASH" as const)
              : t.selectedCustomerId
                ? ("PERMANENT" as const)
                : ("WALKIN_CASH" as const),
        walkInBuyerName: typeof t.walkInBuyerName === "string" ? t.walkInBuyerName : "",
        walkInBuyerPhone: typeof t.walkInBuyerPhone === "string" ? t.walkInBuyerPhone : "",
      }));
    if (valid.length === 0) return null;
    return {
      tickets: valid,
      activeTicketId:
        parsed.activeTicketId && valid.some((t) => t.id === parsed.activeTicketId)
          ? parsed.activeTicketId
          : valid[0].id,
    };
  } catch {
    return null;
  }
}

export function persistTicketsToStorage(
  tenantSlug: string | null | undefined,
  tickets: CounterTicketState[],
  activeTicketId: string
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      getTicketsStorageKey(tenantSlug),
      JSON.stringify({ tickets, activeTicketId })
    );
  } catch {
    // Ignore storage quota errors cleanly
  }
}
