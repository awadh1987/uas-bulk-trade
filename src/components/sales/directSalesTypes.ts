import type { DirectSalesFulfillmentMode } from "@/lib/accounting/ledgerService";
import type {
  CatalogTypeaheadItem,
  CatalogTypeaheadUnitTier,
} from "@/lib/catalog/catalogSearchEngine";

export interface DirectCustomerOption {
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
}

export interface ComposerLine {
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
  selectedCustomerId: string;
  customerSearch: string;
  warehouseId: string;
  fulfillmentMode: DirectSalesFulfillmentMode;
  lines: ComposerLine[];
  settlementMode: "CASH" | "CREDIT" | "SPLIT";
  splitPaidInput: string;
  tenderedCashInput: string;
  treasuryAccountId: string;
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
    factorToBase: number;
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
    selectedCustomerId: "",
    customerSearch: "",
    warehouseId: params.defaultWarehouseId,
    fulfillmentMode: "DIRECT_COUNTER_DISPATCH",
    lines: [],
    settlementMode: "CASH",
    splitPaidInput: "",
    tenderedCashInput: "",
    treasuryAccountId: params.defaultTreasuryId,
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
    },
  ];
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
    const valid = parsed.tickets.filter((t) => t && typeof t.id === "string");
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
