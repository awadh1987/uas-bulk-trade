import type { AmendmentDiffEntry } from "@/lib/clientPortal/portalTypes";

export interface AvailableCustomerOption {
  id: string;
  code: string;
  nameAr: string;
  phone: string;
  creditLimit?: number;
  accountCode?: string | null;
  hasPortalAccount?: boolean;
}

export interface UnlinkedCustomerOption {
  id: string;
  code: string;
  nameAr: string;
  phone: string;
  creditLimit: number;
  accountCode: string | null;
}

export interface UnifiedMergedClientOption {
  clientKey: string;
  clientName: string;
  clientPhone: string;
  accountCode: string | null;
  customerCode: string | null;
  customerId: string | null;
  portalAccountId: string | null;
  portalStatus: string | null;
  creditLimit: number;
  count: number;
  needsSync: boolean;
}

export interface StaffClientAccount {
  id: string;
  customerId: string | null;
  fullName: string;
  tradeName: string | null;
  phone: string;
  email: string;
  avatarUrl?: string;
  avatarColor?: string;
  avatarChar?: string;
  mustChangePassword?: boolean;
  clientType: string;
  preferredPickup: string;
  status: string;
  creditLimit: number;
  linkedCustomerCode?: string | null;
  linkedAccountCode?: string | null;
  createdAt: string;
}

export interface UnifiedClientOption {
  clientKey: string;
  customerId: string | null;
  customerCode: string | null;
  accountCode: string | null;
  portalAccountId: string | null;
  portalStatus: string | null;
  fullName: string;
  tradeName: string | null;
  phone: string;
  email: string | null;
  creditLimit: number;
  orderCount: number;
  openOrderCount: number;
  origin: "UNIFIED" | "ERP_ONLY" | "PORTAL_ONLY";
  needsSync: boolean;
}

export function portalStatusBadgeLabel(status: string | null): string {
  if (status === "ACTIVE") return "مفعل في البوابة";
  if (status === "PENDING_APPROVAL") return "بانتظار الاعتماد";
  if (status === "SUSPENDED") return "موقوف في البوابة";
  if (status === "REJECTED") return "مرفوض";
  return "غير مربوط بالبوابة";
}

export interface StaffRequestLineItem {
  id: string;
  itemId: string | null;
  itemTitle: string;
  requestedQty: number;
  confirmedQty: number | null;
  unitCode?: string;
  unitLabel?: string;
  customUnitLabel?: string | null;
  displayUnitLabel: string;
  unitPrice: number;
  lineTotal: number;
  isNew?: boolean;
  remove?: boolean;
}

export interface StaffRequestItem {
  id: string;
  requestNumber: string;
  status: string;
  statusLabelAr: string;
  pickupType?: string;
  pickupLocation: string;
  pickupNotes: string | null;
  reserveStock: boolean;
  totalEstimated: number;
  totalConfirmed: number;
  linkedInvoiceId: string | null;
  linkedSaleId?: string | null;
  linkedSalesRecordId?: string | null;
  linkedDraftId?: string | null;
  projectId?: string | null;
  creditPaidPlanned?: number;
  debitPlanned?: number;
  approvedByName?: string | null;
  approvedAt?: string | null;
  reviewerRemarks?: string | null;
  amendmentDiff?: AmendmentDiffEntry[];
  revisionNumber?: number;
  returnedToClientAt?: string | null;
  returnedToClientAtDisplay?: string | null;
  returnedByName?: string | null;
  clientResponseStatus?: string | null;
  clientResponseStatusLabelAr?: string | null;
  clientResponseNote?: string | null;
  clientRespondedAt?: string | null;
  clientRespondedAtDisplay?: string | null;
  sectorType?: string;
  submissionType?: string;
  isArchived?: boolean;
  archivedAt?: string | null;
  archivedAtDisplay?: string | null;
  isHiddenByStaff?: boolean;
  createdAt: string;
  createdAtDisplay?: string;
  updatedAt?: string;
  updatedAtDisplay?: string;
  approvedAtDisplay?: string | null;
  reviewedAt?: string | null;
  reviewedAtDisplay?: string | null;
  readyAt?: string | null;
  readyAtDisplay?: string | null;
  handedOverAt?: string | null;
  handedOverAtDisplay?: string | null;
  canArchiveOrHide?: boolean;
  canSafelyDelete?: boolean;
  clientAccount?: {
    id: string;
    fullName: string;
    phone: string;
    customerId: string | null;
    avatarUrl?: string;
    avatarColor?: string;
    avatarChar?: string;
  };
  lines: StaffRequestLineItem[];
}

export interface WhatsAppDraftRecord {
  id: string;
  draftNumber: string;
  direction?: string;
  eventType: string;
  recipientName: string;
  recipientPhone: string;
  originalMessageText: string;
  finalMessageText: string;
  status: string;
  dispatchChannel: string;
  externalMessageId?: string | null;
  retryCount?: number;
  lastError?: string | null;
  approvedByName: string | null;
  approvedAt?: string | null;
  approvedAtDisplay?: string | null;
  sentAt: string | null;
  sentAtDisplay?: string | null;
  deliveredAtDisplay?: string | null;
  readAtDisplay?: string | null;
  skippedReason: string | null;
  createdAt: string;
  createdAtDisplay?: string;
}

export type PortalAdminSectionId =
  | "registrations"
  | "requests"
  | "threads"
  | "catalog"
  | "payments"
  | "payment_channels"
  | "whatsapp"
  | "accounts"
  | "settings";

export type PortalAdminPanelMode = "full_admin" | "sales_desk" | "settings_only";

export interface TenantClientPortalAdminPanelProps {
  initialSection?: PortalAdminSectionId;
  mode?: PortalAdminPanelMode;
  canManageSettings?: boolean;
  onOpenFullPortalAdmin?: (targetSection?: PortalAdminSectionId) => void;
  onOpenPortalHub?: () => void;
  onOpenCatalogPricing?: () => void;
  staffSignature?: string;
  onRefreshState?: () => Promise<void>;
  onToast: (msg: string) => void;
}

