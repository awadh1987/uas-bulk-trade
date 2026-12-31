import type { Account } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isSqliteRuntime } from "@/lib/sqliteBootstrap";
import {
  computeOperatingExpenseTotal,
  computeQrVerificationCode,
  computeSaleTotals,
  computeWorkerWageTotals,
} from "@/lib/formulas";
import type { AccountType } from "./coaCatalog";
import { mapExpenseCategoryToCoaCode, mapProjectIdToSalesRevenueCode } from "./coaCatalog";
import {
  assertPostableAccount,
  deriveGenFields,
  provisionEntityGen6AccountAndCostCenter,
  resolveLineCostCenter,
} from "@/lib/accountingCoreEngine";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { normalizeClientPhone } from "@/lib/clientPortal/clientAuth";
import { computeDocumentTaxTx } from "@/lib/accounting/taxEngine";
import { checkBudgetAvailabilityTx } from "@/lib/accounting/budgetEngine";
import { ensureStandardCoaAccountTx } from "@/lib/accounting/coaEnsureHelper";
import { evaluateAndRouteApprovalTx } from "@/lib/approvalEngine";
import { consumeStockLayersOutTx, recordStockLayerInTx, reverseSalesInvoiceStockTx } from "@/lib/inventoryGlBridge";
import { reserveStockBucketTx } from "@/lib/inventory/stockBucketEngine";
import { convertToBaseQty } from "@/lib/multiUnitInventoryEngine";
import {
  DEFAULT_CONTROL_ACCOUNTS,
  generateNextDocumentNumber,
  parseAccountingSettings,
  type ControlAccountsMap,
  type DocumentSequenceKey,
} from "@/lib/accountingSettings";
import {
  balanceDualCurrencyLines,
  computeRealizedFxGainLoss,
} from "@/lib/multiCurrencyEngine";
import { dAdd, dDiv, dMul, dSub, round2Decimal, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";
import {
  normalizeLinePricingMode,
  resolveItemUnitDivisibility,
  resolveLineAmountPricing,
  type LinePricingMode,
} from "@/lib/sales/amountPricingEngine";
import { emitNotification } from "@/lib/notifications/notificationService";

export type DbClient = Prisma.TransactionClient | typeof prisma;

export interface JournalLineInput {
  accountId?: string;
  accountCode?: string;
  debit?: number;
  credit?: number;
  foreignDebit?: number;
  foreignCredit?: number;
  baseDebit?: number;
  baseCredit?: number;
  currency?: string;
  exchangeRate?: number;
  memo?: string;
  projectId?: string | null;
  subProjectId?: string | null;
  harvestCycleId?: string | null;
  costCenterId?: string | null;
}

export interface AttachmentInput {
  fileName: string;
  fileUrl: string;
  fileType: string;
}

export interface PostJournalEntryInput {
  date?: Date | string;
  reference?: string;
  narrationAr: string;
  narrationEn?: string;
  sourceType?: string;
  sourceId?: string;
  entryType?: "NORMAL" | "OPENING" | "ADJUSTMENT" | "YEAR_END_CLOSING";
  fiscalYearId?: string | null;
  projectId?: string | null;
  subProjectId?: string | null;
  costCenterId?: string | null;
  createdById?: string;
  status?: "DRAFT" | "PENDING_APPROVAL" | "APPROVED" | "POSTED" | "VOIDED";
  lines: JournalLineInput[];
  attachments?: AttachmentInput[];
  allowLockedAdjustment?: boolean;
  skipApprovalCheck?: boolean;
  autoReverseNextPeriod?: boolean;
  autoReverseDate?: Date | string | null;
  recurringScheduleId?: string | null;
  preserveExactLineCostCenters?: boolean;
  tx?: Prisma.TransactionClient;
}

export interface CustomAccountInput {
  nameAr: string;
  nameEn?: string;
  parentCode: string;
  code?: string;
}

export interface PostVendorBillItemInput {
  description: string;
  quantity: number;
  unitPrice: number;
  itemId?: string | null;
  warehouseId?: string | null;
  unitId?: string | null;
  taxCodeId?: string | null;
  whtCodeId?: string | null;
}

export interface PostVendorBillInput {
  vendorId: string;
  projectId: string;
  subProjectId?: string | null;
  purchaseOrderId?: string | null;
  acquisitionCycleId?: string | null;
  billType?: "BILL" | "CREDIT_NOTE" | "DEBIT_NOTE";
  originalBillId?: string | null;
  allocations?: Array<{ billId: string; amount: number }>;
  overrideThreeWayMatch?: boolean;
  supplierInvoiceNumber?: string | null;
  overrideDuplicateSupplierInvoice?: boolean;
  duplicateOverrideById?: string | null;
  duplicateOverrideReason?: string | null;
  overrideBudget?: boolean;
  items?: PostVendorBillItemInput[];
  totalAmount: number;
  currency?: string;
  date?: Date | string;
  dueDate?: Date | string | null;
  taxCodeId?: string | null;
  whtCodeId?: string | null;
  taxInclusive?: boolean;
  isInventory?: boolean;
  debitAccountId?: string | null;
  debitAccountCode?: string | null;
  customAccount?: CustomAccountInput | null;
  notes?: string;
  costCenterId?: string | null;
  createdById?: string;
  skipApprovalCheck?: boolean;
  gatewayProvider?: string;
  gatewayMerchantId?: string;
  gatewayEndpointUrl?: string;
  gatewayCredentialsEnc?: string;
  isSandbox?: boolean;
  linkedPaymentReceiptId?: string | null;
  tenantSlug?: string | null;
  tx?: Prisma.TransactionClient;
}

export interface PostVendorPaymentInput {
  vendorId: string;
  billId?: string | null;
  allocations?: Array<{ billId: string; amount: number }>;
  projectId?: string | null;
  subProjectId?: string | null;
  acquisitionCycleId?: string | null;
  treasuryId: string;
  amount: number;
  transferFee?: number;
  currency?: string;
  date?: Date | string;
  referenceNumber?: string;
  notes?: string;
  costCenterId?: string | null;
  createdById?: string;
  skipApprovalCheck?: boolean;
  gatewayProvider?: string;
  gatewayMerchantId?: string;
  gatewayEndpointUrl?: string;
  gatewayCredentialsEnc?: string;
  isSandbox?: boolean;
  linkedPaymentReceiptId?: string | null;
  tenantSlug?: string | null;
  tx?: Prisma.TransactionClient;
}

export interface PostSalesInvoiceItemInput {
  description: string;
  quantity: number;
  unitPrice: number;
  pricingMode?: LinePricingMode | string | null;
  requestedAmount?: number | null;
  itemId?: string | null;
  warehouseId?: string | null;
  unitId?: string | null;
  unitCode?: string | null;
  unitLabel?: string | null;
  factorToBase?: number | null;
  taxCodeId?: string | null;
  whtCodeId?: string | null;
}

export interface PersistedSalesInvoiceLineUnit {
  lineIndex: number;
  itemId: string | null;
  unitId: string | null;
  unitCode: string;
  unitLabel: string;
  factorToBase: number;
  pricingMode?: LinePricingMode;
  requestedAmount?: number | null;
}

export interface PersistedSalesInvoiceWalkInBuyer {
  name: string;
  phone: string;
  isWalkInCashGuest: boolean;
}

export function parsePersistedInvoiceLineUnits(
  allocationsJson: string | null | undefined
): PersistedSalesInvoiceLineUnit[] {
  if (!allocationsJson) return [];
  try {
    const parsed = JSON.parse(allocationsJson) as {
      __kind?: string;
      lineUnits?: PersistedSalesInvoiceLineUnit[];
    };
    if (parsed && typeof parsed === "object" && parsed.__kind === "INVOICE_LINE_UNITS_V1" && Array.isArray(parsed.lineUnits)) {
      return parsed.lineUnits;
    }
  } catch {
    // ignore malformed json
  }
  return [];
}

export function parsePersistedInvoiceWalkInBuyer(
  allocationsJson: string | null | undefined
): PersistedSalesInvoiceWalkInBuyer | null {
  if (!allocationsJson) return null;
  try {
    const parsed = JSON.parse(allocationsJson) as {
      __kind?: string;
      walkInBuyer?: Partial<PersistedSalesInvoiceWalkInBuyer>;
    };
    if (
      parsed &&
      typeof parsed === "object" &&
      parsed.__kind === "INVOICE_LINE_UNITS_V1" &&
      parsed.walkInBuyer &&
      typeof parsed.walkInBuyer === "object"
    ) {
      return {
        name: String(parsed.walkInBuyer.name || "").trim(),
        phone: String(parsed.walkInBuyer.phone || "").trim(),
        isWalkInCashGuest: Boolean(parsed.walkInBuyer.isWalkInCashGuest),
      };
    }
  } catch {
    // ignore malformed json
  }
  return null;
}

export type DirectSalesFulfillmentMode = "DIRECT_COUNTER_DISPATCH" | "QUEUE_OUTBOUND_PICK";

export interface PostSalesInvoiceInput {
  customerId: string;
  projectId?: string | null;
  subProjectId?: string | null;
  harvestCycleId?: string | null;
  invoiceType?: "INVOICE" | "CREDIT_NOTE" | "DEBIT_NOTE";
  fulfillmentMode?: DirectSalesFulfillmentMode;
  originalInvoiceId?: string | null;
  allocations?: Array<{ invoiceId: string; amount: number }>;
  items?: PostSalesInvoiceItemInput[];
  amount: number;
  currency?: string;
  date?: Date | string;
  dueDate?: Date | string | null;
  taxCodeId?: string | null;
  whtCodeId?: string | null;
  taxInclusive?: boolean;
  overrideCreditLimit?: boolean;
  creditPaidImmediate?: number;
  notes?: string;
  revenueAccountId?: string | null;
  revenueAccountCode?: string | null;
  customAccount?: CustomAccountInput | null;
  sequenceNumber?: string | null;
  dailyBatchLabel?: string | null;
  salesOfficerId?: string | null;
  salesOfficerTitle?: string | null;
  treasuryAccountId?: string | null;
  costCenterId?: string | null;
  createdById?: string;
  skipApprovalCheck?: boolean;
  tenantSlug?: string | null;
  walkInBuyer?: {
    name?: string | null;
    phone?: string | null;
    isWalkInCashGuest?: boolean;
  } | null;
  tx?: Prisma.TransactionClient;
}

export interface PostCustomerReceiptInput {
  customerId: string;
  invoiceId?: string | null;
  allocations?: Array<{ invoiceId: string; amount: number }>;
  projectId?: string | null;
  subProjectId?: string | null;
  treasuryId: string;
  amount: number;
  currency?: string;
  date?: Date | string;
  referenceNumber?: string | null;
  notes?: string;
  costCenterId?: string | null;
  createdById?: string;
  skipApprovalCheck?: boolean;
  gatewayProvider?: string;
  gatewayMerchantId?: string;
  gatewayEndpointUrl?: string;
  gatewayCredentialsEnc?: string;
  isSandbox?: boolean;
  linkedPaymentReceiptId?: string | null;
  tenantSlug?: string | null;
  tx?: Prisma.TransactionClient;
}

export interface FinancialReportFilters {
  fromDate?: string | Date;
  toDate?: string | Date;
  projectId?: string;
  subProjectId?: string;
  costCenterId?: string;
  maxLevel?: number;
  includeYearEndClosing?: boolean;
  client?: DbClient;
}

function toNum(v: Prisma.Decimal | number | string | null | undefined): number {
  return toDecimalNumber(v, 0);
}

function round4(n: number): number {
  return round4Decimal(n);
}

async function runAtomic<T>(
  tx: Prisma.TransactionClient | undefined,
  fn: (client: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  if (tx) return fn(tx);
  return prisma.$transaction(fn);
}

export async function getExchangeRateToYER(
  client: DbClient,
  currency: string,
  asOfDate?: Date | string | null
): Promise<number> {
  const code = (currency || "YER").trim().toUpperCase();
  if (!code || code === "YER") return 1;

  try {
    const settingsRow = await client.systemSettings.findUnique({ where: { id: "default" } });
    const configuredBase = (settingsRow?.defaultCurrency || "YER").trim().toUpperCase();
    if (code === configuredBase) return 1;
  } catch {
    // Fallback to YER base check
  }

  let asOfEnd: Date | undefined;
  if (asOfDate) {
    const parsed = asOfDate instanceof Date ? new Date(asOfDate.getTime()) : new Date(String(asOfDate));
    if (!Number.isNaN(parsed.getTime())) {
      if (typeof asOfDate === "string" && asOfDate.trim().length <= 10) {
        parsed.setUTCHours(23, 59, 59, 999);
      }
      asOfEnd = parsed;
    }
  }

  const datedRate = await client.exchangeRate.findFirst({
    where: {
      currencyCode: code,
      ...(asOfEnd ? { rateDate: { lte: asOfEnd } } : {}),
    },
    orderBy: [{ rateDate: "desc" }, { createdAt: "desc" }],
  });
  if (datedRate && toNum(datedRate.midRate) > 0) {
    return toNum(datedRate.midRate);
  }

  const spotRow = await client.currencyRate.findUnique({ where: { currencyCode: code } });
  if (spotRow && toNum(spotRow.rateToYER) > 0) {
    return toNum(spotRow.rateToYER);
  }

  throw new Error(
    `FX_RATE_NOT_FOUND: لا يوجد سعر صرف معرف للعملة (${code}) / No valid positive exchange rate found for currency ${code}.`
  );
}

export async function getControlAccountsTx(client: DbClient): Promise<ControlAccountsMap> {
  try {
    const settingsRow = await client.systemSettings.findUnique({ where: { id: "default" } });
    return parseAccountingSettings(settingsRow).controlAccounts;
  } catch {
    return { ...DEFAULT_CONTROL_ACCOUNTS };
  }
}

export async function ensureControlAccountTx(
  tx: Prisma.TransactionClient,
  code: string,
  meta: { nameAr: string; nameEn: string; type: AccountType; parentCode: string }
): Promise<Account> {
  const existing = await tx.account.findUnique({ where: { code } });
  if (existing) return existing;
  const parent = await tx.account.findUnique({ where: { code: meta.parentCode } });
  if (!parent && meta.parentCode === "114400") {
    const grandParent = await tx.account.findUnique({ where: { code: "114000" } });
    if (grandParent) {
      const parentCreated = await createHierarchicalAccount({
        code: "114400",
        nameAr: "ضرائب الاستقطاع المستحقة لنا",
        nameEn: "Withholding Taxes Receivable",
        parentId: grandParent.id,
        parentCode: grandParent.code,
        type: "ASSET",
        tx,
      });
      await tx.account.update({ where: { id: parentCreated.id }, data: { isPosting: false, isPostable: false } });
      return createHierarchicalAccount({
        code,
        nameAr: meta.nameAr,
        nameEn: meta.nameEn,
        parentId: parentCreated.id,
        parentCode: parentCreated.code,
        type: meta.type,
        tx,
      });
    }
  }
  if (parent) {
    return createHierarchicalAccount({
      code,
      nameAr: meta.nameAr,
      nameEn: meta.nameEn,
      parentId: parent.id,
      parentCode: parent.code,
      type: meta.type,
      tx,
    });
  }
  return tx.account.create({
    data: {
      code,
      nameAr: meta.nameAr,
      nameEn: meta.nameEn,
      level: 5,
      generation: 5,
      type: meta.type,
      isPosting: true,
      isPostable: true,
    },
  });
}

async function documentCodeExists(
  client: DbClient,
  model: "journalEntry" | "vendorBill" | "paymentVoucher" | "salesInvoice" | "receiptVoucher" | "purchaseOrder" | "goodsReceipt",
  candidate: string
): Promise<boolean> {
  if (model === "journalEntry") {
    return Boolean(await client.journalEntry.findUnique({ where: { entryNumber: candidate }, select: { id: true } }));
  }
  if (model === "vendorBill") {
    return Boolean(await client.vendorBill.findUnique({ where: { billNumber: candidate }, select: { id: true } }));
  }
  if (model === "paymentVoucher") {
    return Boolean(await client.paymentVoucher.findUnique({ where: { voucherNumber: candidate }, select: { id: true } }));
  }
  if (model === "salesInvoice") {
    return Boolean(await client.salesInvoice.findUnique({ where: { invoiceNumber: candidate }, select: { id: true } }));
  }
  if (model === "receiptVoucher") {
    return Boolean(await client.receiptVoucher.findUnique({ where: { voucherNumber: candidate }, select: { id: true } }));
  }
  if (model === "purchaseOrder") {
    return Boolean(await client.purchaseOrder.findUnique({ where: { poNumber: candidate }, select: { id: true } }));
  }
  return Boolean(await client.goodsReceipt.findUnique({ where: { grnNumber: candidate }, select: { id: true } }));
}

async function nextSequenceCode(
  client: DbClient,
  model: "journalEntry" | "vendorBill" | "paymentVoucher" | "salesInvoice" | "receiptVoucher" | "purchaseOrder" | "goodsReceipt",
  prefix: string,
  docDate?: Date
): Promise<string> {
  const year = (docDate || new Date()).getFullYear();

  const seqKeyMap: Partial<Record<typeof model, DocumentSequenceKey>> = {
    journalEntry: "JV",
    vendorBill: "BILL",
    paymentVoucher: "PV",
    salesInvoice: "INV",
    receiptVoucher: "RV",
  };
  const seqKey = seqKeyMap[model];

  if (seqKey) {
    // Acquire transactional write lock on SystemSettings singleton before reading sequence counter
    await client.systemSettings.upsert({
      where: { id: "default" },
      update: { updatedAt: new Date() },
      create: { id: "default" },
    });
    const settingsRow = await client.systemSettings.findUnique({ where: { id: "default" } });
    let sequences = parseAccountingSettings(settingsRow).documentSequences;
    let allocated = generateNextDocumentNumber(seqKey, sequences, year);

    let attempts = 0;
    while ((await documentCodeExists(client, model, allocated.documentNumber)) && attempts < 200) {
      sequences = allocated.nextSequences;
      allocated = generateNextDocumentNumber(seqKey, sequences, year);
      attempts++;
    }
    if (await documentCodeExists(client, model, allocated.documentNumber)) {
      const uniqueSuffix = crypto.randomUUID().slice(0, 6).toUpperCase();
      allocated = {
        ...allocated,
        documentNumber: `${allocated.documentNumber}-${uniqueSuffix}`,
      };
    }

    await client.systemSettings.update({
      where: { id: "default" },
      data: { documentSequencesJson: JSON.stringify(allocated.nextSequences) },
    });

    return allocated.documentNumber;
  }

  let count = 0;
  if (model === "purchaseOrder") count = await client.purchaseOrder.count();
  else if (model === "goodsReceipt") count = await client.goodsReceipt.count();

  let seq = count + 1;
  let candidate = `${prefix}-${year}-${String(seq).padStart(5, "0")}`;
  let guard = 0;
  while ((await documentCodeExists(client, model, candidate)) && guard < 100) {
    seq++;
    candidate = `${prefix}-${year}-${String(seq).padStart(5, "0")}`;
    guard++;
  }
  return candidate;
}

async function resolveActorId(client: DbClient, requestedUserId?: string): Promise<string> {
  if (requestedUserId) {
    const found = await client.user.findUnique({ where: { id: requestedUserId }, select: { id: true } });
    if (found) return found.id;
  }
  const fallback = await client.user.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!fallback) throw new Error("NO_SYSTEM_USER_FOUND");
  return fallback.id;
}

async function resolvePostingAccount(
  client: DbClient,
  line: Pick<JournalLineInput, "accountId" | "accountCode">
) {
  const account = line.accountId
    ? await client.account.findUnique({ where: { id: line.accountId } })
    : line.accountCode
      ? await client.account.findUnique({ where: { code: line.accountCode } })
      : null;

  if (!account) {
    throw new Error(`ACCOUNT_NOT_FOUND:${line.accountCode || line.accountId || "unknown"}`);
  }
  await assertPostableAccount(client, account);
  return account;
}

export const resolveOrProvisionPostingAccountTx = resolveOrCreatePostingAccountTx;

export async function resolveOrCreatePostingAccountTx(
  tx: Prisma.TransactionClient,
  input: {
    accountId?: string | null;
    accountCode?: string | null;
    customAccount?: CustomAccountInput | null;
    fallbackDefaultCode?: string;
    userId?: string | null;
  }
): Promise<Account> {
  // If customAccount is specified with a name and parentCode, create it atomically
  if (
    input.customAccount &&
    input.customAccount.nameAr?.trim() &&
    input.customAccount.parentCode?.trim()
  ) {
    const custom = input.customAccount;
    const parent = await tx.account.findUnique({ where: { code: custom.parentCode.trim() } });
    if (!parent) {
      throw new Error(`PARENT_COA_MISSING: الحساب الأب برمز '${custom.parentCode}' غير موجود لإنشاء الحساب المخصص`);
    }

    return await createHierarchicalAccount({
      code: custom.code?.trim() || undefined,
      nameAr: custom.nameAr.trim(),
      nameEn: custom.nameEn?.trim() || custom.nameAr.trim(),
      parentId: parent.id,
      parentCode: parent.code,
      type: parent.type,
      tx,
      userId: input.userId,
    });
  }

  // Otherwise resolve existing posting leaf account
  const targetCode = input.accountId
    ? undefined
    : input.accountCode?.trim() || input.fallbackDefaultCode;
  return await resolvePostingAccount(tx, {
    accountId: input.accountId || undefined,
    accountCode: targetCode,
  });
}

export async function ensureChildPostingAccount(
  tx: Prisma.TransactionClient,
  parentCode: string,
  nameAr: string,
  nameEn: string,
  type: AccountType
): Promise<string> {
  const parent = await tx.account.findUnique({ where: { code: parentCode } });
  if (!parent) throw new Error(`PARENT_COA_MISSING:${parentCode}`);
  const siblings = await tx.account.findMany({
    where: { parentId: parent.id },
    select: { code: true },
    orderBy: { code: "desc" },
  });
  const baseNum = Number(parentCode);
  let nextNum = baseNum + 1;
  for (const s of siblings) {
    const num = Number(s.code);
    if (Number.isFinite(num) && num >= nextNum) {
      nextNum = num + 1;
    }
  }
  const code = String(nextNum);
  const created = await tx.account.create({
    data: {
      code,
      nameAr,
      nameEn,
      level: 5,
      type,
      isPosting: true,
      parentId: parent.id,
      ...deriveGenFields(5, true, parent.id),
    },
  });
  return created.id;
}

export async function ensureCustomerWithAccountTx(
  tx: Prisma.TransactionClient,
  input: {
    name: string;
    phone?: string;
    nameEn?: string;
    address?: string;
    costCenterId?: string | null;
    tenantSlug?: string | null;
  }
) {
  const cleanName = input.name.trim();
  const activeTenantSlug = (input.tenantSlug || getActiveTenantSlug() || "default").trim().toLowerCase() || "default";
  const rawPhone = String(input.phone || "").trim();
  const phoneNorm = rawPhone ? normalizeClientPhone(rawPhone) : { valid: false, normalized: "" };

  let existing =
    (await tx.customer.findFirst({ where: { name: cleanName, tenantSlug: activeTenantSlug } })) ||
    (await tx.customer.findFirst({ where: { nameAr: cleanName, tenantSlug: activeTenantSlug } })) ||
    (await tx.customer.findUnique({ where: { name: cleanName } }));

  if (!existing && phoneNorm.valid && phoneNorm.normalized) {
    const exactPhoneMatch = await tx.customer.findFirst({
      where: {
        tenantSlug: activeTenantSlug,
        OR: [{ phone: phoneNorm.normalized }, { phone: rawPhone }],
      },
      orderBy: { createdAt: "asc" },
    });
    if (exactPhoneMatch) {
      existing = exactPhoneMatch;
    } else {
      const tenantCustomers = await tx.customer.findMany({
        where: { tenantSlug: activeTenantSlug, phone: { not: "" } },
        orderBy: { createdAt: "asc" },
      });
      existing =
        tenantCustomers.find((c) => {
          const chk = normalizeClientPhone(c.phone);
          return chk.valid && chk.normalized === phoneNorm.normalized;
        }) || null;
    }
  }

  if (existing) {
    const nextPhone = phoneNorm.valid ? phoneNorm.normalized : rawPhone;
    if (nextPhone && !existing.phone?.trim()) {
      return tx.customer.update({ where: { id: existing.id }, data: { phone: nextPhone } });
    }
    return existing;
  }
  const customerId = crypto.randomUUID();
  const prov = await provisionEntityGen6AccountAndCostCenter(
    { entityType: "CUSTOMER", entityId: customerId, nameAr: cleanName, nameEn: input.nameEn || cleanName, costCenterId: input.costCenterId ?? null },
    tx
  );
  const accountId = prov.account.id;
  const count = await tx.customer.count();
  return tx.customer.create({
    data: {
      id: customerId,
      tenantSlug: activeTenantSlug,
      glAccountId: accountId,
      costCenterId: prov.costCenterId,
      code: `CUST-${String(count + 1).padStart(3, "0")}-${Date.now().toString().slice(-3)}`,
      name: cleanName,
      nameAr: cleanName,
      nameEn: input.nameEn || cleanName,
      phone: phoneNorm.valid ? phoneNorm.normalized : rawPhone,
      address: input.address || null,
      accountId,
    },
  });
}

export async function ensureWorkerWithAccountTx(
  tx: Prisma.TransactionClient,
  input: { name: string; defaultDailyWage?: number; phone?: string; costCenterId?: string | null }
) {
  const cleanName = input.name.trim();
  const existing = await tx.worker.findUnique({ where: { name: cleanName } });
  if (existing) {
    let accountId = existing.accountId;
    let costCenterId = input.costCenterId || existing.costCenterId;
    if (!accountId || !existing.glAccountId || !costCenterId) {
      const prov = await provisionEntityGen6AccountAndCostCenter(
        { entityType: "WORKER", entityId: existing.id, nameAr: cleanName, nameEn: cleanName, costCenterId },
        tx
      );
      accountId = accountId || prov.account.id;
      costCenterId = prov.costCenterId;
    }
    return tx.worker.update({
      where: { id: existing.id },
      data: {
        defaultDailyWage: input.defaultDailyWage ?? existing.defaultDailyWage,
        accountId,
        glAccountId: existing.glAccountId ?? accountId,
        costCenterId,
      },
    });
  }
  const workerId = crypto.randomUUID();
  const prov = await provisionEntityGen6AccountAndCostCenter(
    { entityType: "WORKER", entityId: workerId, nameAr: cleanName, nameEn: cleanName, costCenterId: input.costCenterId ?? null },
    tx
  );
  const accountId = prov.account.id;
  return tx.worker.create({
    data: {
      id: workerId,
      glAccountId: accountId,
      costCenterId: prov.costCenterId,
      name: cleanName,
      phone: input.phone || "",
      defaultDailyWage: input.defaultDailyWage ?? 0,
      accountId,
    },
  });
}

export async function createVendorWithAccountTx(
  tx: Prisma.TransactionClient,
  input: {
    nameAr: string;
    nameEn?: string;
    phone: string;
    email?: string;
    taxRegistration?: string;
    address?: string;
    costCenterId?: string | null;
  }
) {
  const vendorId = crypto.randomUUID();
  const prov = await provisionEntityGen6AccountAndCostCenter(
    { entityType: "VENDOR", entityId: vendorId, nameAr: input.nameAr.trim(), nameEn: input.nameEn?.trim() || input.nameAr.trim(), costCenterId: input.costCenterId ?? null },
    tx
  );
  const accountId = prov.account.id;
  const count = await tx.vendor.count();
  return tx.vendor.create({
    data: {
      id: vendorId,
      glAccountId: accountId,
      costCenterId: prov.costCenterId,
      code: `VND-${String(count + 1).padStart(3, "0")}-${Date.now().toString().slice(-3)}`,
      nameAr: input.nameAr.trim(),
      nameEn: input.nameEn?.trim() || null,
      phone: input.phone.trim() || "777000000",
      email: input.email?.trim() || null,
      taxRegistration: input.taxRegistration?.trim() || null,
      address: input.address?.trim() || null,
      accountId,
    },
    include: { account: true },
  });
}

/**
 * Core atomic double-entry journal posting engine.
 * Enforces:
 * 1. At least 2 non-zero lines
 * 2. Strict Tier-5 posting accounts only
 * 3. Harvest cycle period lock check
 * 4. Strict balance invariant: Sum(DebitBase) === Sum(CreditBase)
 */
export async function postJournalEntry(input: PostJournalEntryInput) {
  return runAtomic(input.tx, async (tx) => {
    if (!input.lines || input.lines.length < 2) {
      throw new Error("JOURNAL_MIN_TWO_LINES: A journal entry must contain at least 2 lines.");
    }

    const createdById = await resolveActorId(tx, input.createdById);
    const entryDate = input.date ? new Date(input.date) : new Date();
    const entryNumber = await nextSequenceCode(tx, "journalEntry", "JV", entryDate);
    const entryType = input.entryType || "NORMAL";

    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const parsedSettings = parseAccountingSettings(settingsRow);
    const controlAccounts = parsedSettings.controlAccounts;

    const effectiveSourceType = input.sourceType || "MANUAL";
    const isSystemRolloverOpening =
      entryType === "OPENING" &&
      (effectiveSourceType === "YEAR_END_ROLLOVER" || effectiveSourceType === "OPENING");

    if (entryType !== "YEAR_END_CLOSING" && !isSystemRolloverOpening) {
      await assertCommercialPostingDateOpenTx(tx, entryDate, {
        allowSoftCloseOverride: Boolean(input.allowLockedAdjustment),
        allowPeriodLockOverride: Boolean(input.allowLockedAdjustment),
      });
    }

    let resolvedFiscalYearId = input.fiscalYearId ?? null;
    if (!resolvedFiscalYearId) {
      const matchingFy = await tx.fiscalYear.findFirst({
        where: { startDate: { lte: entryDate }, endDate: { gte: entryDate } },
        select: { id: true },
      });
      resolvedFiscalYearId = matchingFy?.id ?? null;
    }

    let totalDebitBase = 0;
    let totalCreditBase = 0;
    let hasNonYerCurrency = false;

    const preparedLines: Array<{
      accountId: string;
      debit: number;
      credit: number;
      currency: string;
      currencyCode: string;
      exchangeRate: number;
      foreignDebit: number;
      foreignCredit: number;
      debitBase: number;
      creditBase: number;
      baseDebit: number;
      baseCredit: number;
      memo: string;
      projectId: string | null;
      subProjectId: string | null;
      harvestCycleId: string | null;
      costCenterId: string | null;
    }> = [];

    for (const line of input.lines) {
      const account = await resolvePostingAccount(tx, line);
      const isDirectManualOrAi =
        effectiveSourceType === "MANUAL" ||
        effectiveSourceType === "RECURRING_JOURNAL" ||
        effectiveSourceType === "AI_DOCUMENT_EXTRACT" ||
        effectiveSourceType.startsWith("AI_COPILOT_");
      if (isDirectManualOrAi) {
        const code = String(account.code || "").trim();
        const subType = String(account.subLedgerType || "NONE").toUpperCase();
        const whtRecCode = controlAccounts.whtReceivableAccount || "114401";
        const isControlAccount =
          code.startsWith("1121") ||
          code.startsWith("2111") ||
          code.startsWith("113") ||
          code === "215101" ||
          code === "114301" ||
          code === "114401" ||
          code === whtRecCode ||
          code === "214101" ||
          code === "214201" ||
          subType === "CUSTOMER" ||
          subType === "VENDOR" ||
          subType === "INVENTORY" ||
          subType === "TAX";
        if (isControlAccount) {
          throw new Error(
            `CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN: Account ${code} (${account.nameAr}) is a protected sub-ledger control account and cannot be posted to via ${effectiveSourceType} journal entry.`
          );
        }
      }
      const debit = round4(Number(line.debit) || 0);
      const credit = round4(Number(line.credit) || 0);
      const explicitBaseDr = line.baseDebit !== undefined ? round4(Number(line.baseDebit) || 0) : undefined;
      const explicitBaseCr = line.baseCredit !== undefined ? round4(Number(line.baseCredit) || 0) : undefined;
      const hasBaseOnlyReval =
        debit === 0 &&
        credit === 0 &&
        ((explicitBaseDr !== undefined && explicitBaseDr > 0) ||
          (explicitBaseCr !== undefined && explicitBaseCr > 0));

      if (debit < 0 || credit < 0) {
        throw new Error("NEGATIVE_LINE_AMOUNT: Debit and Credit amounts cannot be negative.");
      }
      if (!hasBaseOnlyReval && debit === 0 && credit === 0) {
        throw new Error("ZERO_LINE_AMOUNT: Journal line cannot have both Debit and Credit equal to 0.");
      }
      if ((debit > 0 && credit > 0) || ((explicitBaseDr ?? 0) > 0 && (explicitBaseCr ?? 0) > 0)) {
        throw new Error("DUAL_SIDED_LINE: A single journal line cannot carry both Debit and Credit.");
      }

      const currency = (line.currency || "YER").toUpperCase();
      if (currency !== "YER") hasNonYerCurrency = true;
      const rate =
        currency === "YER"
          ? 1
          : line.exchangeRate && line.exchangeRate > 0
            ? line.exchangeRate
            : await getExchangeRateToYER(tx, currency, entryDate);

      const foreignDebit =
        line.foreignDebit !== undefined ? round4(Number(line.foreignDebit) || 0) : debit;
      const foreignCredit =
        line.foreignCredit !== undefined ? round4(Number(line.foreignCredit) || 0) : credit;
      const debitBase =
        explicitBaseDr !== undefined && (explicitBaseDr > 0 || debit === 0)
          ? explicitBaseDr
          : dMul(debit, rate, 4);
      const creditBase =
        explicitBaseCr !== undefined && (explicitBaseCr > 0 || credit === 0)
          ? explicitBaseCr
          : dMul(credit, rate, 4);

      totalDebitBase = dAdd(totalDebitBase, debitBase, 4);
      totalCreditBase = dAdd(totalCreditBase, creditBase, 4);

      preparedLines.push({
        accountId: account.id,
        debit,
        credit,
        currency,
        currencyCode: currency,
        exchangeRate: rate,
        foreignDebit,
        foreignCredit,
        debitBase,
        creditBase,
        baseDebit: debitBase,
        baseCredit: creditBase,
        memo: line.memo || input.narrationAr,
        projectId: line.projectId !== undefined ? line.projectId : input.projectId ?? null,
        subProjectId:
          line.subProjectId !== undefined
            ? line.subProjectId
            : input.subProjectId ?? null,
        harvestCycleId: line.harvestCycleId ?? null,
        costCenterId: input.preserveExactLineCostCenters
          ? line.costCenterId ?? null
          : resolveLineCostCenter({
            line: line.costCenterId,
            entry: input.costCenterId,
            accountDefault: account.defaultCostCenterId,
          }),
      });
    }

    const baseImbalance = dSub(totalDebitBase, totalCreditBase, 4);
    if (
      Math.abs(baseImbalance) > 0.0001 &&
      Math.abs(baseImbalance) <= 1.0 &&
      hasNonYerCurrency
    ) {
      const fxRoundingCode = controlAccounts.fxRoundingAccount || "532103";
      const fxCheck = balanceDualCurrencyLines(
        preparedLines.map((l) => ({
          accountId: l.accountId,
          currencyCode: l.currencyCode,
          exchangeRate: l.exchangeRate,
          foreignDebit: l.foreignDebit,
          foreignCredit: l.foreignCredit,
          baseDebit: l.baseDebit,
          baseCredit: l.baseCredit,
          memo: l.memo,
        })),
        fxRoundingCode
      );
      if (fxCheck.ok && fxCheck.lines.length > preparedLines.length) {
        const roundingLine = fxCheck.lines[fxCheck.lines.length - 1];
        const roundingAccount = await ensureControlAccountTx(tx, fxRoundingCode, {
          nameAr: "فروق تقريب العملات الأجنبية",
          nameEn: "FX Rounding Adjustment",
          type: "EXPENSE",
          parentCode: "532100",
        });
        preparedLines.push({
          accountId: roundingAccount.id,
          debit: roundingLine.foreignDebit,
          credit: roundingLine.foreignCredit,
          currency: "YER",
          currencyCode: "YER",
          exchangeRate: 1,
          foreignDebit: roundingLine.foreignDebit,
          foreignCredit: roundingLine.foreignCredit,
          debitBase: roundingLine.baseDebit,
          creditBase: roundingLine.baseCredit,
          baseDebit: roundingLine.baseDebit,
          baseCredit: roundingLine.baseCredit,
          memo: roundingLine.memo || "فروق تقريب عملات أجنبية / FX rounding adjustment",
          projectId: input.projectId ?? null,
          subProjectId: input.subProjectId ?? null,
          harvestCycleId: null,
          costCenterId: input.costCenterId ?? null,
        });
        totalDebitBase = dAdd(totalDebitBase, roundingLine.baseDebit, 4);
        totalCreditBase = dAdd(totalCreditBase, roundingLine.baseCredit, 4);
      }
    }

    const balanceTol = hasNonYerCurrency ? 0.005 : 0.0001;
    if (Math.abs(dSub(totalDebitBase, totalCreditBase, 4)) > balanceTol) {
      throw new Error(
        `UNBALANCED_JOURNAL_ENTRY: Sum(Debits)=${totalDebitBase} !== Sum(Credits)=${totalCreditBase}`
      );
    }

    // Wave 4 Cost Center Integrity: reject explicitly supplied inactive/archived CostCenters,
    // and strip any inactive/archived account.defaultCostCenterId fallback (while allowing
    // preserveExactLineCostCenters reversals of historical entries).
    if (!input.preserveExactLineCostCenters) {
      const explicitCcIds = new Set<string>();
      if (input.costCenterId) explicitCcIds.add(input.costCenterId);
      for (const rawLine of input.lines) {
        if (rawLine.costCenterId) explicitCcIds.add(rawLine.costCenterId);
      }
      const allResolvedCcIds = new Set<string>(explicitCcIds);
      for (const pl of preparedLines) {
        if (pl.costCenterId) allResolvedCcIds.add(pl.costCenterId);
      }
      if (allResolvedCcIds.size > 0) {
        const ccRows = await tx.costCenter.findMany({
          where: { id: { in: Array.from(allResolvedCcIds) } },
          select: { id: true, code: true, isActive: true, archivedAt: true },
        });
        const ccById = new Map(ccRows.map((c) => [c.id, c]));
        for (const ccId of explicitCcIds) {
          const row = ccById.get(ccId);
          if (!row || !row.isActive || row.archivedAt !== null) {
            throw new Error(`COST_CENTER_INACTIVE_OR_NOT_FOUND:${ccId}`);
          }
        }
        for (const pl of preparedLines) {
          if (pl.costCenterId) {
            const row = ccById.get(pl.costCenterId);
            if (!row || !row.isActive || row.archivedAt !== null) {
              pl.costCenterId = null;
            }
          }
        }
      }
    }

    const autoReverseNextPeriod = Boolean(input.autoReverseNextPeriod);
    let resolvedAutoReverseDate: Date | null = null;
    if (autoReverseNextPeriod) {
      if (input.autoReverseDate) {
        resolvedAutoReverseDate = new Date(input.autoReverseDate);
      } else {
        resolvedAutoReverseDate = new Date(
          Date.UTC(entryDate.getUTCFullYear(), entryDate.getUTCMonth() + 1, 1, 12, 0, 0)
        );
      }
    } else if (input.autoReverseDate) {
      resolvedAutoReverseDate = new Date(input.autoReverseDate);
    }

    const entry = await tx.journalEntry.create({
      data: {
        entryNumber,
        date: entryDate,
        reference: input.reference || entryNumber,
        narrationAr: input.narrationAr,
        narrationEn: input.narrationEn || null,
        status: input.status || "POSTED",
        documentStatus: input.status || "POSTED",
        sourceType: input.sourceType || "MANUAL",
        sourceId: input.sourceId || null,
        entryType,
        fiscalYearId: resolvedFiscalYearId,
        projectId: input.projectId || null,
        subProjectId: input.subProjectId || null,
        createdById,
        autoReverseNextPeriod,
        autoReverseDate: resolvedAutoReverseDate,
        recurringScheduleId: input.recurringScheduleId || null,
        lines: { create: preparedLines },
        ...(input.attachments && input.attachments.length > 0
          ? {
            attachments: {
              create: input.attachments.map((att) => ({
                fileName: att.fileName,
                fileUrl: att.fileUrl,
                fileType: att.fileType,
              })),
            },
          }
          : {}),
      },
      include: {
        lines: { include: { account: true } },
        attachments: true,
      },
    });

    // Unified Approval Gate for direct/manual GL journals
    const documentDelegatedSources = new Set([
      "REVERSAL",
      "FX_REVALUATION",
      "VENDOR_BILL",
      "VENDOR_PAYMENT",
      "SALES_INVOICE",
      "CUSTOMER_RECEIPT",
      "EXPENSE",
      "WORKER_ACCRUAL",
      "WORKER_PAYOUT",
      "INVENTORY_MOVEMENT",
      "BANK_GATEWAY_PAYOUT",
      "BANK_GATEWAY_COLLECTION",
      "FIXED_ASSET_ACQUISITION",
      "FIXED_ASSET_DEPRECIATION",
      "FIXED_ASSET_DISPOSAL",
      "BANK_RECONCILIATION",
      "PDC_RECEIPT",
      "PDC_ISSUE",
      "PDC_CLEARANCE",
      "PDC_BOUNCE",
      "PETTY_CASH",
      "ADVANCE_SETTLEMENT",
      "AR_ECL_PROVISION",
      "AR_BAD_DEBT_WRITEOFF",
      "AR_BAD_DEBT_RECOVERY",
      "LANDED_COST_ALLOCATION",
      "INVENTORY_NRV_ADJUSTMENT",
      "SAAS_SUBSCRIPTION",
      "SAAS_REVENUE_RECOGNITION",
      "POS_SHIFT",
      "POS_Z_REPORT",
      "PAYROLL_ACCRUAL",
      "PAYROLL_RUN",
      "PAYROLL_PAYOUT",
      "EOSB_ACCRUAL",
      "EOSB_SETTLEMENT",
      "RECEIPT_VOUCHER",
      "INTERCOMPANY",
      "OVERHEAD_ALLOCATION",
      "YEAR_END_CLOSING",
      "OPENING",
    ]);
    let finalEntry = entry;
    if (
      !input.skipApprovalCheck &&
      entry.status === "POSTED" &&
      (entryType === "NORMAL" ||
        (entryType === "ADJUSTMENT" && (effectiveSourceType === "MANUAL" || effectiveSourceType === "ADJUSTMENT"))) &&
      !documentDelegatedSources.has(entry.sourceType || "")
    ) {
      const approval = await evaluateAndRouteApprovalTx(tx, {
        module: "ACCOUNTING",
        actionType: "GL_POSTING",
        targetType: "JournalEntry",
        targetId: entry.id,
        documentNumber: entry.entryNumber,
        summaryAr: entry.narrationAr,
        summaryEn: entry.narrationEn || entry.narrationAr,
        amountBase: totalDebitBase,
        currencyCode: "YER",
        afterSnapshot: {
          entryNumber: entry.entryNumber,
          totalDebitBase,
          date: entryDate.toISOString().slice(0, 10),
        },
        requestedById: createdById,
      });
      if (approval.requiresApproval) {
        finalEntry = await tx.journalEntry.findUniqueOrThrow({
          where: { id: entry.id },
          include: {
            lines: { include: { account: true } },
            attachments: true,
          },
        });
      }
    }

    await tx.auditLog.create({
      data: {
        userId: createdById,
        action: finalEntry.status === "POSTED" ? "POST" : "CREATE",
        entity: "JournalEntry",
        entityId: finalEntry.id,
        details: {
          entryNumber: finalEntry.entryNumber,
          totalDebitBase,
          totalCreditBase,
          sourceType: finalEntry.sourceType,
          reference: finalEntry.reference,
        },
      },
    });

    // Suppress individual bell floods for bulk imports, opening balances, and automated migrations.
    const srcUpper = String(finalEntry.sourceType || "").toUpperCase();
    const isBulkOrSystemPosting =
      srcUpper.includes("IMPORT") ||
      srcUpper.includes("MIGRAT") ||
      srcUpper.includes("OPENING") ||
      srcUpper.includes("SEED") ||
      srcUpper.includes("BULK") ||
      srcUpper.includes("SYNC");

    if (finalEntry.status === "POSTED" && !isBulkOrSystemPosting) {
      await emitNotification(
        {
          eventType: "JOURNAL_POSTED",
          channel: "general",
          severity: "SUCCESS",
          titleAr: `تم ترحيل قيد يومية (${finalEntry.entryNumber})`,
          titleEn: `Journal Entry Posted (${finalEntry.entryNumber})`,
          messageAr: `${finalEntry.narrationAr} — الإجمالي: ${totalDebitBase.toLocaleString("en-US")} ريال`,
          messageEn: `${finalEntry.narrationEn || finalEntry.narrationAr} — Total: ${totalDebitBase.toLocaleString("en-US")} YER`,
          targetTab: "ledger",
          targetEntityType: "JournalEntry",
          targetEntityId: finalEntry.id,
          actorUserId: createdById,
          metadata: { entryNumber: finalEntry.entryNumber, totalDebitBase, sourceType: finalEntry.sourceType },
        },
        tx
      );
    }

    return finalEntry;
  });
}

/**
 * Immutable reversal: keeps original POSTED (marking isReversed=true) and posts an
 * offsetting entry swapping DR/CR while preserving costCenterId, currencyCode, foreign* & base*.
 */
export async function reverseJournalEntry(input: {
  journalEntryId: string;
  createdById?: string;
  reason?: string;
  date?: Date | string;
  allowLockedAdjustment?: boolean;
  allowSubledgerReversal?: boolean;
  skipOriginalPeriodLockCheck?: boolean;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    const original = await tx.journalEntry.findUnique({
      where: { id: input.journalEntryId },
      include: { lines: { include: { account: { select: { code: true } } } } },
    });
    if (!original) throw new Error("JOURNAL_NOT_FOUND");
    if (original.status === "VOIDED" || original.isReversed) {
      throw new Error("JOURNAL_ALREADY_VOIDED");
    }
    if (original.status !== "POSTED" || original.documentStatus !== "POSTED") {
      throw new Error("JOURNAL_NOT_POSTED: Only POSTED journal entries can be reversed.");
    }
    if (original.entryType === "YEAR_END_CLOSING" || original.entryType === "OPENING") {
      throw new Error("CLOSING_OR_OPENING_REVERSAL_FORBIDDEN: Cannot reverse closing or opening entries directly.");
    }
    if (original.sourceType === "REVERSAL") {
      throw new Error("REVERSAL_OF_REVERSAL_FORBIDDEN: Cannot reverse an existing reversal journal entry.");
    }
    const subledgerOwnedSources = new Set([
      "SALES_INVOICE",
      "VENDOR_BILL",
      "CUSTOMER_RECEIPT",
      "VENDOR_PAYMENT",
      "FIXED_ASSET_ACQUISITION",
      "FIXED_ASSET_DEPRECIATION",
      "FIXED_ASSET_DISPOSAL",
      "BANK_RECONCILIATION",
      "PDC_RECEIPT",
      "PDC_ISSUE",
      "PDC_CLEARANCE",
      "PDC_BOUNCE",
      "PETTY_CASH",
      "ADVANCE_SETTLEMENT",
      "AR_ECL_PROVISION",
      "AR_BAD_DEBT_WRITEOFF",
      "AR_BAD_DEBT_RECOVERY",
      "LANDED_COST_ALLOCATION",
      "INVENTORY_NRV_ADJUSTMENT",
      "SAAS_SUBSCRIPTION",
      "SAAS_REVENUE_RECOGNITION",
      "POS_SHIFT",
      "POS_Z_REPORT",
      "PAYROLL_ACCRUAL",
      "PAYROLL_RUN",
      "PAYROLL_PAYOUT",
      "EOSB_ACCRUAL",
      "EOSB_SETTLEMENT",
      "RECEIPT_VOUCHER",
      "EXPENSE",
      "WORKER_ACCRUAL",
      "WORKER_PAYOUT",
      "GOODS_RECEIPT",
      "INVENTORY_MOVEMENT",
    ]);
    if (!input.allowSubledgerReversal && subledgerOwnedSources.has(original.sourceType || "")) {
      throw new Error(
        `SUBLEDGER_JOURNAL_REVERSAL_FORBIDDEN: Journal entry ${original.entryNumber} is owned by sub-ledger (${original.sourceType}). Reverse or void it from the source document.`
      );
    }

    if (!input.allowLockedAdjustment && !input.skipOriginalPeriodLockCheck) {
      await assertCommercialPostingDateOpenTx(tx, original.date);
    }
    const reversalDate = input.date
      ? new Date(input.date)
      : input.allowLockedAdjustment
        ? new Date()
        : original.date;
    await assertCommercialPostingDateOpenTx(tx, reversalDate, {
      allowSoftCloseOverride: Boolean(input.allowLockedAdjustment),
      allowPeriodLockOverride: Boolean(input.allowLockedAdjustment),
    });

    // Atomic concurrency lock preventing double-reversal race conditions
    const lockGuard = await tx.journalEntry.updateMany({
      where: {
        id: original.id,
        isReversed: false,
        status: "POSTED",
        documentStatus: "POSTED",
      },
      data: { isReversed: true },
    });
    if (lockGuard.count === 0) {
      throw new Error("JOURNAL_ALREADY_REVERSED_OR_NOT_POSTED");
    }

    const reversal = await postJournalEntry({
      tx,
      date: reversalDate,
      reference: `REV-${original.entryNumber}`,
      narrationAr: `قيد عكسي لإلغاء القيد ${original.entryNumber}${input.reason ? `: ${input.reason}` : ""}`,
      narrationEn: `Reversal of ${original.entryNumber}${input.reason ? `: ${input.reason}` : ""}`,
      sourceType: "REVERSAL",
      sourceId: original.id,
      projectId: original.projectId,
      subProjectId: original.subProjectId,
      costCenterId: null,
      preserveExactLineCostCenters: true,
      createdById: input.createdById,
      status: "POSTED",
      allowLockedAdjustment: Boolean(input.allowLockedAdjustment),
      skipApprovalCheck: true,
      lines: original.lines.map((l) => ({
        accountId: l.accountId,
        debit: toNum(l.credit),
        credit: toNum(l.debit),
        foreignDebit: toNum(l.foreignCredit),
        foreignCredit: toNum(l.foreignDebit),
        baseDebit: toNum(l.baseCredit) || toNum(l.creditBase),
        baseCredit: toNum(l.baseDebit) || toNum(l.debitBase),
        currency: l.currencyCode || l.currency,
        exchangeRate: toNum(l.exchangeRate),
        memo: `عكس: ${l.memo || original.entryNumber}`,
        projectId: l.projectId,
        subProjectId: l.subProjectId,
        harvestCycleId: l.harvestCycleId,
        costCenterId: l.costCenterId ?? null,
      })),
    });

    await tx.journalEntry.update({
      where: { id: original.id },
      data: {
        status: "POSTED",
        documentStatus: "POSTED",
        isReversed: true,
        reversedByEntryId: reversal.id,
      },
    });

    if (original.lines.some((l) => l.account?.code?.startsWith("111"))) {
      await syncTreasuryBalancesFromGlTx(tx);
    }

    const actorId = await resolveActorId(tx, input.createdById);
    await tx.auditLog.create({
      data: {
        userId: actorId,
        action: "VOID",
        entity: "JournalEntry",
        entityId: original.id,
        details: { reversedByEntryNumber: reversal.entryNumber, reason: input.reason || "" },
      },
    });

    return reversal;
  });
}

/**
 * 1. Atomic Vendor Bill Posting:
 *    - Creates VendorBill
 *    - Posts balanced JournalEntry: DR Inventory (1132xx) or Project Expense (52xxxx), CR Vendor Payable (2111xx)
 */
export async function postVendorBill(input: PostVendorBillInput) {
  return runAtomic(input.tx, async (tx) => {
    const vendor = await tx.vendor.findUnique({
      where: { id: input.vendorId },
      include: { account: true },
    });
    if (!vendor) throw new Error("VENDOR_NOT_FOUND");

    const project = await tx.project.findUnique({ where: { id: input.projectId } });
    if (!project) throw new Error("PROJECT_NOT_FOUND");

    const computedFromItems =
      input.items && input.items.length > 0
        ? input.items.reduce(
          (sum, item) => dAdd(sum, dMul(Number(item.quantity), Number(item.unitPrice), 4), 4),
          0
        )
        : 0;
    const rawAmount = round4(input.totalAmount > 0 ? input.totalAmount : computedFromItems);
    if (rawAmount <= 0) throw new Error("INVALID_BILL_AMOUNT");

    const billType = input.billType || "BILL";
    const billDate = input.date ? new Date(input.date) : new Date();
    const currency = (input.currency || "YER").toUpperCase();
    const rate = await getExchangeRateToYER(tx, currency, billDate);
    const billNumber = await nextSequenceCode(tx, "vendorBill", "BILL", billDate);
    const controlAccounts = await getControlAccountsTx(tx);
    const activeBillSlugCheck = input.tenantSlug || getActiveTenantSlug();
    const cleanSupplierInv = input.supplierInvoiceNumber?.trim() || null;

    if (cleanSupplierInv && billType === "BILL") {
      const duplicateBill = await tx.vendorBill.findFirst({
        where: {
          tenantSlug: activeBillSlugCheck,
          vendorId: vendor.id,
          billType: "BILL",
          supplierInvoiceNumber: { equals: cleanSupplierInv, mode: "insensitive" },
          status: { notIn: ["VOIDED", "REJECTED"] },
          documentStatus: { notIn: ["VOIDED", "REJECTED"] },
        },
        select: { id: true, billNumber: true, date: true, totalAmount: true },
      });
      if (duplicateBill) {
        const allowDupOverride =
          Boolean(input.overrideDuplicateSupplierInvoice) &&
          Boolean(input.duplicateOverrideReason && input.duplicateOverrideReason.trim().length > 0);
        if (!allowDupOverride) {
          throw new Error(
            `DUPLICATE_SUPPLIER_INVOICE: رقم فاتورة المورد (${cleanSupplierInv}) مسجل مسبقاً لدى نفس المورد في الفاتورة ${duplicateBill.billNumber} / Duplicate supplier invoice number (${cleanSupplierInv}) already exists in ${duplicateBill.billNumber}.`
          );
        }
        await tx.auditLog.create({
          data: {
            userId: await resolveActorId(tx, input.duplicateOverrideById || input.createdById),
            action: "POST",
            entity: "VendorBill",
            entityId: duplicateBill.id,
            details: {
              event: "DUPLICATE_SUPPLIER_INVOICE_OVERRIDE",
              supplierInvoiceNumber: cleanSupplierInv,
              existingBillNumber: duplicateBill.billNumber,
              newBillNumber: billNumber,
              reason: input.duplicateOverrideReason!.trim(),
            },
          },
        });
      }
    }

    // Calculate line-level or document-level tax (VAT Input + WHT)
    // Calculate line-level or document-level tax (VAT Input + WHT) grouped by TaxCode GL accounts
    let netAmount = 0;
    let taxAmount = 0;
    let whtAmount = 0;
    let grossAmount = 0;
    const purchaseTaxByAccount = new Map<string, number>();
    const whtByAccount = new Map<string, number>();
    const defaultInputVatCode = controlAccounts.taxReceivableAccount || "114301";
    const defaultWhtPayCode = controlAccounts.whtPayableAccount || "214201";

    const preparedItems: Array<{
      itemId: string | null;
      warehouseId: string | null;
      taxCodeId: string | null;
      description: string;
      unitId: string | null;
      quantity: number;
      unitPrice: number;
      netAmount: number;
      taxAmount: number;
      whtAmount: number;
      totalAmount: number;
    }> = [];

    if (input.items && input.items.length > 0) {
      for (const it of input.items) {
        const lineBase = round4(dMul(Number(it.quantity) || 0, Number(it.unitPrice) || 0, 4));
        const taxBreak = await computeDocumentTaxTx(tx, {
          baseAmount: lineBase,
          taxCodeId: it.taxCodeId ?? input.taxCodeId,
          whtCodeId: it.whtCodeId ?? input.whtCodeId,
          taxInclusive: input.taxInclusive,
          asOfDate: billDate,
        });
        netAmount = dAdd(netAmount, taxBreak.netAmount, 4);
        taxAmount = dAdd(taxAmount, taxBreak.taxAmount, 4);
        whtAmount = dAdd(whtAmount, taxBreak.whtAmount, 4);
        grossAmount = dAdd(grossAmount, taxBreak.grossAmount, 4);
        if (taxBreak.taxAmount > 0.0001) {
          const vatCode = taxBreak.purchaseTaxAccountCode || defaultInputVatCode;
          purchaseTaxByAccount.set(vatCode, dAdd(purchaseTaxByAccount.get(vatCode) ?? 0, taxBreak.taxAmount, 4));
        }
        if (taxBreak.whtAmount > 0.0001) {
          const wCode = taxBreak.whtAccountCode || defaultWhtPayCode;
          whtByAccount.set(wCode, dAdd(whtByAccount.get(wCode) ?? 0, taxBreak.whtAmount, 4));
        }
        preparedItems.push({
          itemId: it.itemId ?? null,
          warehouseId: it.warehouseId ?? null,
          taxCodeId: it.taxCodeId ?? input.taxCodeId ?? null,
          description: it.description || "صنف مشتريات",
          unitId: it.unitId ?? null,
          quantity: Number(it.quantity) || 0,
          unitPrice: Number(it.unitPrice) || 0,
          netAmount: taxBreak.netAmount,
          taxAmount: taxBreak.taxAmount,
          whtAmount: taxBreak.whtAmount,
          totalAmount: taxBreak.grossAmount,
        });
      }
    } else {
      const docTax = await computeDocumentTaxTx(tx, {
        baseAmount: rawAmount,
        taxCodeId: input.taxCodeId,
        whtCodeId: input.whtCodeId,
        taxInclusive: input.taxInclusive,
        asOfDate: billDate,
      });
      netAmount = docTax.netAmount;
      taxAmount = docTax.taxAmount;
      whtAmount = docTax.whtAmount;
      grossAmount = docTax.grossAmount;
      if (docTax.taxAmount > 0.0001) {
        const vatCode = docTax.purchaseTaxAccountCode || defaultInputVatCode;
        purchaseTaxByAccount.set(vatCode, docTax.taxAmount);
      }
      if (docTax.whtAmount > 0.0001) {
        const wCode = docTax.whtAccountCode || defaultWhtPayCode;
        whtByAccount.set(wCode, docTax.whtAmount);
      }
    }

    const totalAmount = round4(grossAmount);
    const payableToVendor = round4(dSub(totalAmount, whtAmount, 4));

    // Step 2.3 / Phase 5: Centralized 3-Way Matching Enforcement (PO vs GRN vs Bill)
    if (input.purchaseOrderId && billType === "BILL") {
      const [po, settingsRow] = await Promise.all([
        tx.purchaseOrder.findUnique({
          where: { id: input.purchaseOrderId },
          include: {
            goodsReceipts: true,
            bills: {
              where: { status: { not: "VOIDED" }, documentStatus: { not: "VOIDED" }, billType: "BILL" },
              select: { id: true, subTotal: true, totalAmount: true },
            },
          },
        }),
        tx.systemSettings.findUnique({ where: { id: "default" } }),
      ]);
      if (!po) throw new Error("PO_NOT_FOUND");

      const settings = parseAccountingSettings(settingsRow);
      if (settings.enforceThreeWayMatch && !input.overrideThreeWayMatch) {
        const postedGrns = po.goodsReceipts.filter(
          (g) => g.status === "grn_posted" || g.journalEntryId !== null || toNum(g.receivedTotal) > 0
        );
        if (postedGrns.length === 0) {
          throw new Error(
            `THREE_WAY_MATCH_GRN_REQUIRED: لا يمكن اعتماد فاتورة لأمر الشراء (${po.poNumber}) قبل ترحيل سند استلام مخزني (GRN).`
          );
        }
        const poNetTotal = toNum(po.subTotal) || toNum(po.grandTotal);
        const postedGrnTotal = postedGrns.reduce((s, g) => dAdd(s, toNum(g.receivedTotal), 4), 0);
        const priorBilledNet = po.bills.reduce((s, b) => dAdd(s, toNum(b.subTotal) || toNum(b.totalAmount), 4), 0);
        const cumulativeBilledNet = dAdd(priorBilledNet, netAmount, 4);
        const allowedTolerance = Math.max(
          settings.threeWayToleranceAmount,
          (poNetTotal * settings.threeWayTolerancePct) / 100
        );
        if (
          netAmount - postedGrnTotal > allowedTolerance ||
          cumulativeBilledNet - postedGrnTotal > allowedTolerance ||
          cumulativeBilledNet - poNetTotal > allowedTolerance
        ) {
          throw new Error(
            `THREE_WAY_MATCH_VARIANCE_EXCEEDED: إجمالي الفواتير الصافية (${cumulativeBilledNet}) يتجاوز تفاوت المطابقة الثلاثية المسموح (${allowedTolerance.toFixed(2)}) مع أمر الشراء (${poNetTotal}) والاستلام (${postedGrnTotal}).`
          );
        }
      }
    }

    // Validate multi-bill allocations for Purchase CREDIT_NOTE
    const billAllocList: Array<{ billId: string; amount: number; origCurr: string; currentPaid: number; currentTotal: number }> = [];
    let unappliedBillCredit = 0;
    const isCreditNote = billType === "CREDIT_NOTE";
    if (isCreditNote) {
      const requestedAllocs =
        input.allocations && input.allocations.length > 0
          ? input.allocations.filter((a) => a.billId && Number(a.amount) > 0)
          : [];
      if (requestedAllocs.length > 0) {
        const totalAlloc = requestedAllocs.reduce((s, a) => dAdd(s, Number(a.amount), 4), 0);
        if (totalAlloc > payableToVendor + 0.01) {
          throw new Error(`OVER_ALLOCATION: إجمالي توزيع الإشعار الدائن (${totalAlloc}) يتجاوز قيمته (${payableToVendor}).`);
        }
        for (const alloc of requestedAllocs) {
          const origBill = await tx.vendorBill.findUnique({ where: { id: alloc.billId } });
          if (!origBill) throw new Error(`BILL_NOT_FOUND:${alloc.billId}`);
          if (origBill.vendorId !== vendor.id) throw new Error("BILL_VENDOR_MISMATCH");
          if (origBill.status === "VOIDED" || origBill.documentStatus === "VOIDED" || origBill.billType === "CREDIT_NOTE") {
            throw new Error(`INVALID_ALLOCATION_TARGET:${origBill.billNumber}`);
          }
          if (Number(alloc.amount) > toNum(origBill.balanceDue) + 0.01) {
            throw new Error(
              `ALLOCATION_EXCEEDS_BALANCE_DUE: المبلغ الموزع (${alloc.amount}) يتجاوز الرصيد المستحق على الفاتورة ${origBill.billNumber} (${toNum(origBill.balanceDue)}).`
            );
          }
          billAllocList.push({
            billId: origBill.id,
            amount: round4(Number(alloc.amount)),
            origCurr: (origBill.currency || "YER").toUpperCase(),
            currentPaid: toNum(origBill.paidAmount),
            currentTotal: toNum(origBill.totalAmount),
          });
        }
        unappliedBillCredit = Math.max(0, dSub(payableToVendor, totalAlloc, 4));
      } else if (input.originalBillId) {
        const origBill = await tx.vendorBill.findUnique({ where: { id: input.originalBillId } });
        if (origBill && origBill.status !== "VOIDED" && toNum(origBill.balanceDue) > 0.005) {
          const applyAmt = Math.min(payableToVendor, toNum(origBill.balanceDue));
          billAllocList.push({
            billId: origBill.id,
            amount: round4(applyAmt),
            origCurr: (origBill.currency || "YER").toUpperCase(),
            currentPaid: toNum(origBill.paidAmount),
            currentTotal: toNum(origBill.totalAmount),
          });
          unappliedBillCredit = Math.max(0, dSub(payableToVendor, applyAmt, 4));
        } else {
          unappliedBillCredit = payableToVendor;
        }
      } else {
        unappliedBillCredit = payableToVendor;
      }
    }

    // Check if linked PO already posted GRN/IR inventory accrual and compute remaining unbilled accrual for PPV clearing
    let hasPostedGrnAccrual = false;
    let remainingGrnAccrual = 0;
    let ppvAllowedTolerance = 0;
    if (input.purchaseOrderId && input.isInventory) {
      const [accruedGrns, priorPoBills, ppvSettingsRow] = await Promise.all([
        tx.goodsReceipt.findMany({
          where: { purchaseOrderId: input.purchaseOrderId, journalEntryId: { not: null } },
          select: { receivedTotal: true },
        }),
        tx.vendorBill.findMany({
          where: {
            purchaseOrderId: input.purchaseOrderId,
            status: { not: "VOIDED" },
            documentStatus: { not: "VOIDED" },
            billType: "BILL",
          },
          select: { subTotal: true, totalAmount: true },
        }),
        tx.systemSettings.findUnique({ where: { id: "default" } }),
      ]);
      hasPostedGrnAccrual = accruedGrns.length > 0;
      if (hasPostedGrnAccrual) {
        const postedGrnTotal = accruedGrns.reduce((s, g) => dAdd(s, toNum(g.receivedTotal), 4), 0);
        const priorBilled = priorPoBills.reduce((s, b) => dAdd(s, toNum(b.subTotal) || toNum(b.totalAmount), 4), 0);
        remainingGrnAccrual = Math.max(0, round4(dSub(postedGrnTotal, priorBilled, 4)));
        const ppvSettings = parseAccountingSettings(ppvSettingsRow);
        ppvAllowedTolerance = Math.max(
          ppvSettings.threeWayToleranceAmount,
          (postedGrnTotal * ppvSettings.threeWayTolerancePct) / 100,
          0.01
        );
      }
    }

    const grnClearingCode = controlAccounts.grnClearingAccount || "215101";
    const defaultDebitCode = input.isInventory
      ? hasPostedGrnAccrual
        ? grnClearingCode
        : controlAccounts.inventoryInputsAccount || controlAccounts.inventoryAssetAccount || "113201"
      : controlAccounts.operatingExpenseAccount || "524101";
    const debitAccount = await resolveOrCreatePostingAccountTx(tx, {
      accountId: input.debitAccountId,
      accountCode: input.debitAccountCode,
      customAccount: input.customAccount,
      fallbackDefaultCode: defaultDebitCode,
      userId: input.createdById,
    });

    const costCenterId = input.costCenterId ?? project.costCenterId ?? vendor.costCenterId ?? null;
    if (!isCreditNote && debitAccount.type === "EXPENSE") {
      await checkBudgetAvailabilityTx(tx, {
        accountId: debitAccount.id,
        date: billDate,
        proposedBaseAmount: round4(dMul(netAmount, rate, 4)),
        costCenterId,
        projectId: project.id,
        overrideBudget: input.overrideBudget,
        actorUserId: input.createdById,
      });
    }

    const jeLines: JournalLineInput[] = [];
    if (!isCreditNote) {
      const ppvDiff =
        hasPostedGrnAccrual &&
          debitAccount.code === grnClearingCode &&
          remainingGrnAccrual > 0.005
          ? round4(dSub(netAmount, remainingGrnAccrual, 4))
          : 0;
      const shouldPostPpv =
        Math.abs(ppvDiff) > 0.005 &&
        (Math.abs(ppvDiff) <= ppvAllowedTolerance ||
          Boolean(input.overrideThreeWayMatch) ||
          netAmount > remainingGrnAccrual);

      if (shouldPostPpv) {
        jeLines.push({
          accountId: debitAccount.id,
          debit: remainingGrnAccrual,
          currency,
          exchangeRate: rate,
          memo: input.notes || `إقفال وسيط استلام البضائع (${billType}) من ${vendor.nameAr}`,
          projectId: project.id,
          subProjectId: input.subProjectId ?? null,
        });
        const ppvAccountCode = controlAccounts.cogsInventoryAccount || "512201";
        jeLines.push({
          accountCode: ppvAccountCode,
          ...(ppvDiff > 0 ? { debit: ppvDiff } : { credit: Math.abs(ppvDiff) }),
          currency,
          exchangeRate: rate,
          memo:
            ppvDiff > 0
              ? `فرق سعر مشتريات (PPV) - ${billNumber}`
              : `وفر/فرق سعر مشتريات (PPV) - ${billNumber}`,
          projectId: project.id,
          subProjectId: input.subProjectId ?? null,
        });
      } else {
        jeLines.push({
          accountId: debitAccount.id,
          debit: netAmount,
          currency,
          exchangeRate: rate,
          memo: input.notes || `مشتريات (${billType}) من ${vendor.nameAr}`,
          projectId: project.id,
          subProjectId: input.subProjectId ?? null,
        });
      }
      for (const [vatCode, amt] of purchaseTaxByAccount.entries()) {
        if (amt > 0.005) {
          jeLines.push({
            accountCode: vatCode,
            debit: round4(amt),
            currency,
            exchangeRate: rate,
            memo: `ضريبة مدخلات - ${billNumber}`,
            projectId: project.id,
            subProjectId: input.subProjectId ?? null,
          });
        }
      }
      for (const [wCode, amt] of whtByAccount.entries()) {
        if (amt > 0.005) {
          jeLines.push({
            accountCode: wCode,
            credit: round4(amt),
            currency,
            exchangeRate: rate,
            memo: `ضريبة استقطاع من المنبع - ${billNumber}`,
            projectId: project.id,
            subProjectId: input.subProjectId ?? null,
          });
        }
      }
      jeLines.push({
        accountId: vendor.accountId,
        credit: payableToVendor,
        currency,
        exchangeRate: rate,
        memo: `ذمة دائنة - ${vendor.nameAr} (${billNumber})`,
        projectId: project.id,
        subProjectId: input.subProjectId ?? null,
      });
    } else {
      // Purchase Credit Note: DR Vendor Payable, CR Expense/Inventory & Input VAT
      jeLines.push({
        accountId: vendor.accountId,
        debit: payableToVendor,
        currency,
        exchangeRate: rate,
        memo: `إشعار دائن مورد ${billNumber} - ${vendor.nameAr}`,
        projectId: project.id,
        subProjectId: input.subProjectId ?? null,
      });
      jeLines.push({
        accountId: debitAccount.id,
        credit: netAmount,
        currency,
        exchangeRate: rate,
        memo: `عكس مشتريات (إشعار دائن) - ${billNumber}`,
        projectId: project.id,
        subProjectId: input.subProjectId ?? null,
      });
      for (const [vatCode, amt] of purchaseTaxByAccount.entries()) {
        if (amt > 0.005) {
          jeLines.push({
            accountCode: vatCode,
            credit: round4(amt),
            currency,
            exchangeRate: rate,
            memo: `عكس ضريبة مدخلات - ${billNumber}`,
            projectId: project.id,
            subProjectId: input.subProjectId ?? null,
          });
        }
      }
      for (const [wCode, amt] of whtByAccount.entries()) {
        if (amt > 0.005) {
          jeLines.push({
            accountCode: wCode,
            debit: round4(amt),
            currency,
            exchangeRate: rate,
            memo: `عكس ضريبة استقطاع - ${billNumber}`,
            projectId: project.id,
            subProjectId: input.subProjectId ?? null,
          });
        }
      }
    }

    let je = await postJournalEntry({
      tx,
      date: billDate,
      costCenterId,
      reference: billNumber,
      narrationAr: `${isCreditNote ? "إشعار دائن مورد" : billType === "DEBIT_NOTE" ? "إشعار مدين مورد" : "فاتورة مورد"} ${billNumber} - ${vendor.nameAr} (${project.nameAr})`,
      narrationEn: `Vendor ${billType} ${billNumber} - ${vendor.nameEn || vendor.nameAr}`,
      sourceType: "VENDOR_BILL",
      projectId: project.id,
      subProjectId: input.subProjectId ?? null,
      createdById: input.createdById,
      status: "POSTED",
      skipApprovalCheck: true,
      lines: jeLines,
    });

    const activeBillTenantSlug =
      (input.tenantSlug || getActiveTenantSlug() || "default").trim().toLowerCase() || "default";

    const bill = await tx.vendorBill.create({
      data: {
        tenantSlug: activeBillTenantSlug,
        billNumber,
        billType,
        originalBillId: input.originalBillId ?? (billAllocList[0]?.billId ?? null),
        allocationsJson: billAllocList.length > 0 ? JSON.stringify(billAllocList.map((a) => ({ billId: a.billId, amount: a.amount }))) : null,
        unappliedAmount: isCreditNote ? unappliedBillCredit : 0,
        vendorId: vendor.id,
        projectId: project.id,
        subProjectId: input.subProjectId ?? null,
        purchaseOrderId: input.purchaseOrderId ?? null,
        acquisitionCycleId: input.acquisitionCycleId ?? null,
        date: billDate,
        dueDate: input.dueDate ? new Date(input.dueDate) : null,
        status: isCreditNote ? "PAID" : "POSTED",
        subTotal: netAmount,
        taxAmount,
        whtAmount,
        totalAmount: payableToVendor,
        paidAmount: isCreditNote ? payableToVendor : 0,
        balanceDue: isCreditNote ? 0 : payableToVendor,
        currency,
        currencyCode: currency,
        exchangeRate: rate,
        foreignAmount: payableToVendor,
        baseAmount: dMul(payableToVendor, rate, 4),
        isInventory: Boolean(input.isInventory),
        debitAccountId: debitAccount.id,
        costCenterId,
        journalEntryId: je.id,
        supplierInvoiceNumber: cleanSupplierInv,
        duplicateOverrideById:
          cleanSupplierInv && input.overrideDuplicateSupplierInvoice
            ? input.duplicateOverrideById || input.createdById || null
            : null,
        duplicateOverrideReason:
          cleanSupplierInv && input.overrideDuplicateSupplierInvoice
            ? input.duplicateOverrideReason?.trim() || null
            : null,
        notes: input.notes || null,
        ...(preparedItems.length > 0 ? { items: { create: preparedItems } } : {}),
      },
      include: { vendor: true, project: true, subProject: true, purchaseOrder: true, items: true },
    });

    await tx.journalEntry.update({ where: { id: je.id }, data: { sourceId: bill.id } });

    const approval = await evaluateAndRouteApprovalTx(tx, {
      module: "PROCUREMENT",
      actionType: "CREATE_AND_POST",
      targetType: "VendorBill",
      targetId: bill.id,
      documentNumber: bill.billNumber,
      summaryAr: `اعتماد فاتورة المورد ${bill.billNumber} - ${vendor.nameAr}`,
      summaryEn: `Vendor Bill ${bill.billNumber} - ${vendor.nameEn || vendor.nameAr}`,
      amountBase: dMul(payableToVendor, rate, 4),
      currencyCode: currency,
      afterSnapshot: { billNumber: bill.billNumber, totalAmount: payableToVendor, currency },
      requestedById: input.createdById,
      skipApprovalCheck: input.skipApprovalCheck,
    });

    if (approval.requiresApproval) {
      je = await tx.journalEntry.update({
        where: { id: je.id },
        data: { status: "PENDING_APPROVAL", documentStatus: "PENDING_APPROVAL" },
        include: { lines: { include: { account: true } }, attachments: true },
      });
      await tx.vendorBill.update({
        where: { id: bill.id },
        data: { status: "PENDING_APPROVAL", documentStatus: "PENDING_APPROVAL" },
      });
    } else {
      // Defer StockLayer & PO status mutation until approved (no pre-approval side-effects!)
      if (input.isInventory && !hasPostedGrnAccrual && !isCreditNote && preparedItems.length > 0) {
        const defaultWh = await tx.warehouse.findFirst({ orderBy: { isDefault: "desc" } });
        for (const it of preparedItems) {
          if (!it.itemId) continue;
          const targetWhId = it.warehouseId || defaultWh?.id;
          if (!targetWhId) continue;
          const itemRec = await tx.inventoryItem.findUnique({
            where: { id: it.itemId },
            include: { conversions: true },
          });
          if (!itemRec) continue;
          let factor = 1;
          if (it.unitId && it.unitId !== itemRec.baseUnitId) {
            const conv = itemRec.conversions.find((c) => c.unitId === it.unitId);
            if (conv && Number(conv.factorToBase) > 0) factor = Number(conv.factorToBase);
          }
          const qtyBase = convertToBaseQty(it.quantity, factor);
          const unitCostBase = dMul(dDiv(it.netAmount, qtyBase || 1, 6), rate, 4);
          await recordStockLayerInTx(tx, {
            itemId: it.itemId,
            warehouseId: targetWhId,
            enteredQty: it.quantity,
            enteredUnitId: it.unitId || itemRec.baseUnitId,
            factorToBase: factor,
            qtyBase,
            unitCostBase,
            movementType: "PURCHASE_IN",
            referenceType: "BILL",
            referenceId: bill.id,
            projectId: project.id,
            costCenterId,
            date: billDate,
            postGl: false,
          });
        }
      }

      if (input.purchaseOrderId && !isCreditNote) {
        await tx.purchaseOrder.update({
          where: { id: input.purchaseOrderId },
          data: { status: "POSTED" },
        });
      }

      if (isCreditNote && billAllocList.length > 0) {
        for (const alloc of billAllocList) {
          const origBill = await tx.vendorBill.findUnique({ where: { id: alloc.billId } });
          if (origBill && origBill.status !== "VOIDED") {
            const nextPaid = dAdd(toNum(origBill.paidAmount), alloc.amount, 4);
            const nextDue = Math.max(0, dSub(toNum(origBill.totalAmount), nextPaid, 4));
            await tx.vendorBill.update({
              where: { id: origBill.id },
              data: {
                paidAmount: nextPaid,
                balanceDue: nextDue,
                status: nextDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
              },
            });
          }
        }
      }
    }

    const actorId = await resolveActorId(tx, input.createdById);
    await tx.auditLog.create({
      data: {
        userId: actorId,
        action: approval.requiresApproval ? "CREATE" : "POST",
        entity: "VendorBill",
        entityId: bill.id,
        details: {
          billNumber: bill.billNumber,
          totalAmount: payableToVendor,
          taxAmount,
          whtAmount,
          currency,
          journalEntryNumber: je.entryNumber,
          ...(input.overrideThreeWayMatch ? { threeWayMatchOverride: true } : {}),
        },
      },
    });

    const finalBill = approval.requiresApproval
      ? await tx.vendorBill.findUniqueOrThrow({
        where: { id: bill.id },
        include: { vendor: true, project: true, subProject: true, purchaseOrder: true, items: true },
      })
      : bill;

    return { bill: finalBill, journalEntry: je, approvalRequest: approval.request };
  });
}

/**
 * 2. Atomic Vendor Payment Posting:
 *    - Decrements VendorBill balanceDue & TreasuryAccount balance
 *    - Posts balanced JournalEntry: DR Vendor Payable (2111xx), CR Treasury (1111xx / 1112xx)
 */
export async function postVendorPayment(input: PostVendorPaymentInput) {
  return runAtomic(input.tx, async (tx) => {
    const vendor = await tx.vendor.findUnique({ where: { id: input.vendorId } });
    if (!vendor) throw new Error("VENDOR_NOT_FOUND");

    if (!isSqliteRuntime()) {
      await tx.$queryRawUnsafe(
        `SELECT id FROM "TreasuryAccount" WHERE id = $1 FOR UPDATE`,
        input.treasuryId
      );
    }
    const treasury = await tx.treasuryAccount.findUnique({ where: { id: input.treasuryId } });
    if (!treasury) throw new Error("TREASURY_NOT_FOUND");

    const amount = round4(input.amount);
    if (amount <= 0) throw new Error("INVALID_PAYMENT_AMOUNT");
    const transferFee = Math.max(0, round4(Number(input.transferFee) || 0));

    const payDate = input.date ? new Date(input.date) : new Date();
    const currency = (input.currency || treasury.currency || "YER").toUpperCase();
    const rate = await getExchangeRateToYER(tx, currency, payDate);
    const amountYER = dMul(amount, rate, 4);
    const feeYER = dMul(transferFee, rate, 4);
    const totalOut = dAdd(amount, transferFee, 4);
    const totalOutYER = dAdd(amountYER, feeYER, 4);
    const voucherNumber = await nextSequenceCode(tx, "paymentVoucher", "PV", payDate);
    const controlAccounts = await getControlAccountsTx(tx);

    let projectId: string | null = input.projectId ?? null;
    let subProjectId: string | null = input.subProjectId ?? null;
    let acquisitionCycleId: string | null = input.acquisitionCycleId ?? null;
    let linkedBillCurrency = currency;
    let settledBillForeignAmt = amount;
    let bookedBillRate = rate;

    const activePayTenantSlug =
      (input.tenantSlug || getActiveTenantSlug() || "default").trim().toLowerCase() || "default";
    const trimmedRef = input.referenceNumber ? input.referenceNumber.trim() : null;
    if (trimmedRef) {
      const dupPay = await tx.paymentVoucher.findFirst({
        where: {
          tenantSlug: activePayTenantSlug,
          vendorId: vendor.id,
          referenceNumber: trimmedRef,
          documentStatus: { notIn: ["VOIDED", "REJECTED"] },
        },
        select: { id: true, voucherNumber: true },
      });
      if (dupPay) {
        throw new Error(
          `DUPLICATE_PAYMENT_REFERENCE: رقم المرجع (${trimmedRef}) مستخدم مسبقاً في سند الصرف ${dupPay.voucherNumber}.`
        );
      }
    }

    const rawAllocList =
      input.allocations && input.allocations.length > 0
        ? input.allocations.filter((a) => a.billId && Number(a.amount) > 0)
        : input.billId
          ? [{ billId: input.billId, amount }]
          : [];

    // Aggregate duplicate billIds so repeated rows in allocations[] cannot exceed balanceDue
    const allocMap = new Map<string, number>();
    for (const a of rawAllocList) {
      allocMap.set(a.billId, dAdd(allocMap.get(a.billId) ?? 0, Number(a.amount), 4));
    }
    const allocList = Array.from(allocMap.entries()).map(([billId, amt]) => ({ billId, amount: round4(amt) }));

    const totalAllocated = allocList.reduce((s, a) => dAdd(s, Number(a.amount), 4), 0);
    const unappliedAmount = Math.max(0, round4(dSub(amount, totalAllocated, 4)));
    const validatedBillUpdates: Array<{ billId: string; nextPaid: number; nextDue: number; nextStatus: string }> = [];
    const apSettlementLines: JournalLineInput[] = [];
    let netRealizedFxGain = 0;
    let netRealizedFxLoss = 0;

    if (allocList.length > 0) {
      if (totalAllocated > amount + 0.01) {
        throw new Error(
          `OVER_ALLOCATION: إجمالي التوزيع على الفواتير (${totalAllocated}) يتجاوز مبلغ سند الصرف (${amount}).`
        );
      }

      const sortedBillIds = allocList.map((a) => a.billId).sort();
      if (!isSqliteRuntime() && sortedBillIds.length > 0) {
        for (const bid of sortedBillIds) {
          await tx.$queryRawUnsafe(`SELECT id FROM "VendorBill" WHERE id = $1 FOR UPDATE`, bid);
        }
      }
      // Batch-fetch bills & their AP line exchange rates to eliminate N+1 loop queries
      const billsBatch = await tx.vendorBill.findMany({
        where: { id: { in: sortedBillIds } },
      });
      const billById = new Map(billsBatch.map((b) => [b.id, b]));
      const billJeIds = Array.from(
        new Set(billsBatch.map((b) => b.journalEntryId).filter((id): id is string => Boolean(id)))
      );
      const billApLines =
        billJeIds.length > 0
          ? await tx.journalEntryLine.findMany({
              where: { journalEntryId: { in: billJeIds }, accountId: vendor.accountId },
              select: { journalEntryId: true, exchangeRate: true },
            })
          : [];
      const billApRateByJeId = new Map<string, number>();
      for (const ln of billApLines) {
        if (!billApRateByJeId.has(ln.journalEntryId) && toNum(ln.exchangeRate) > 0) {
          billApRateByJeId.set(ln.journalEntryId, toNum(ln.exchangeRate));
        }
      }
      let primaryProcessed = false;
      for (const alloc of allocList) {
        const bill = billById.get(alloc.billId);
        if (!bill) throw new Error(`BILL_NOT_FOUND:${alloc.billId}`);
        if (bill.vendorId !== vendor.id) throw new Error(`BILL_VENDOR_MISMATCH:${bill.billNumber}`);
        if (bill.status === "VOIDED" || bill.documentStatus === "VOIDED" || bill.billType === "CREDIT_NOTE") {
          throw new Error(`INVALID_ALLOCATION_TARGET:${bill.billNumber}`);
        }
        if (toNum(bill.balanceDue) <= 0.005) {
          throw new Error(`BILL_ALREADY_PAID: الفاتورة (${bill.billNumber}) مسددة بالكامل مسبقاً.`);
        }
        projectId = projectId || bill.projectId;
        subProjectId = subProjectId || bill.subProjectId;
        acquisitionCycleId = acquisitionCycleId || bill.acquisitionCycleId;
        const bCurr = (bill.currency || "YER").toUpperCase();
        const currentBillSpotRate = await getExchangeRateToYER(tx, bCurr, payDate);
        const allocBase = dMul(Number(alloc.amount), rate, 4);
        const amountInBillCurr = currency === bCurr ? Number(alloc.amount) : dDiv(allocBase, currentBillSpotRate, 4);

        if (amountInBillCurr > toNum(bill.balanceDue) + 0.01) {
          throw new Error(
            `ALLOCATION_EXCEEDS_BALANCE_DUE: المبلغ الموزع (${amountInBillCurr}) يتجاوز الرصيد المستحق على الفاتورة ${bill.billNumber} (${toNum(bill.balanceDue)}).`
          );
        }

        let billBookedRate = toNum(bill.exchangeRate) > 0 && bCurr !== "YER" ? toNum(bill.exchangeRate) : currentBillSpotRate;
        if (bill.journalEntryId) {
          const batchedRate = billApRateByJeId.get(bill.journalEntryId);
          if (batchedRate && batchedRate > 0) {
            billBookedRate = batchedRate;
          }
        }
        if (!primaryProcessed) {
          linkedBillCurrency = bCurr;
          bookedBillRate = billBookedRate;
          settledBillForeignAmt = allocList.length === 1 ? amountInBillCurr : amount;
          primaryProcessed = true;
        }

        if (bCurr !== "YER" && amountInBillCurr > 0) {
          const effectiveAllocRate = dDiv(allocBase, amountInBillCurr, 6);
          if (Math.abs(effectiveAllocRate - billBookedRate) > 0.0001) {
            const fx = computeRealizedFxGainLoss({
              foreignAmount: amountInBillCurr,
              bookedRate: billBookedRate,
              settlementRate: effectiveAllocRate,
              side: "PAYABLE",
            });
            netRealizedFxGain = dAdd(netRealizedFxGain, fx.gainAmount, 4);
            netRealizedFxLoss = dAdd(netRealizedFxLoss, fx.lossAmount, 4);
            apSettlementLines.push({
              accountId: vendor.accountId,
              debit: amountInBillCurr,
              baseDebit: fx.bookedBase,
              currency: bCurr,
              exchangeRate: billBookedRate,
              memo: `${input.notes || `سداد للمورد ${vendor.nameAr}`} (${bill.billNumber})`,
              projectId,
              subProjectId,
            });
          } else {
            apSettlementLines.push({
              accountId: vendor.accountId,
              debit: amountInBillCurr,
              baseDebit: allocBase,
              currency: bCurr,
              exchangeRate: effectiveAllocRate,
              memo: `${input.notes || `سداد للمورد ${vendor.nameAr}`} (${bill.billNumber})`,
              projectId,
              subProjectId,
            });
          }
        } else {
          apSettlementLines.push({
            accountId: vendor.accountId,
            debit: allocBase,
            baseDebit: allocBase,
            currency: "YER",
            exchangeRate: 1,
            memo: `${input.notes || `سداد للمورد ${vendor.nameAr}`} (${bill.billNumber})`,
            projectId,
            subProjectId,
          });
        }

        const nextPaid = dAdd(bill.paidAmount, amountInBillCurr, 4);
        const nextDue = Math.max(0, dSub(bill.totalAmount, nextPaid, 4));
        validatedBillUpdates.push({
          billId: bill.id,
          nextPaid,
          nextDue,
          nextStatus: nextDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
        });
      }
    }

    let paymentUnappliedAccountCode: string | null = null;
    if (unappliedAmount > 0.005 || apSettlementLines.length === 0) {
      const unappForeign = apSettlementLines.length === 0 ? amount : unappliedAmount;
      const vendorAdvanceCode = controlAccounts.vendorAdvancesAccount || "114101";
      const vendorAdvanceAcc = await ensureStandardCoaAccountTx(tx, vendorAdvanceCode);
      paymentUnappliedAccountCode = vendorAdvanceAcc.code;
      apSettlementLines.push({
        accountId: vendorAdvanceAcc.id,
        debit: unappForeign,
        currency,
        exchangeRate: rate,
        memo: input.notes || `دفعة مقدمة تحت الحساب للمورد ${vendor.nameAr}`,
        projectId,
        subProjectId,
      });
    }

    const treasuryRate = await getExchangeRateToYER(tx, treasury.currency, payDate);
    const totalOutInTreasuryCurr = dDiv(totalOutYER, treasuryRate, 4);

    void linkedBillCurrency;
    void settledBillForeignAmt;
    void bookedBillRate;

    const feeAccountCode = controlAccounts.bankFeeAccount || "531201";
    const fxGainCode = controlAccounts.realizedFxGainAccount || "421101";
    const fxLossCode = controlAccounts.realizedFxLossAccount || "532101";

    const netFxDelta = round4(dSub(netRealizedFxGain, netRealizedFxLoss, 4));
    let fxLine: JournalLineInput | null = null;
    if (netFxDelta > 0.005) {
      const fxGainAcc = await ensureControlAccountTx(tx, fxGainCode, {
        nameAr: "أرباح فروق عملة محققة",
        nameEn: "Realized FX Gain",
        type: "REVENUE",
        parentCode: "421100",
      });
      fxLine = {
        accountId: fxGainAcc.id,
        credit: netFxDelta,
        currency: "YER",
        exchangeRate: 1,
        memo: `أرباح فروق عملة محققة لسند الصرف ${voucherNumber}`,
        projectId,
        subProjectId,
      };
    } else if (netFxDelta < -0.005) {
      const fxLossAcc = await ensureControlAccountTx(tx, fxLossCode, {
        nameAr: "خسائر فروق عملة محققة",
        nameEn: "Realized FX Loss",
        type: "EXPENSE",
        parentCode: "532100",
      });
      fxLine = {
        accountId: fxLossAcc.id,
        debit: Math.abs(netFxDelta),
        currency: "YER",
        exchangeRate: 1,
        memo: `خسائر فروق عملة محققة لسند الصرف ${voucherNumber}`,
        projectId,
        subProjectId,
      };
    }

    const lines: JournalLineInput[] = [
      ...apSettlementLines,
      ...(transferFee > 0
        ? [
          {
            accountCode: feeAccountCode,
            debit: transferFee,
            currency,
            exchangeRate: rate,
            memo: `رسوم تحويل سند الصرف ${voucherNumber}`,
            projectId,
            subProjectId,
          },
        ]
        : []),
      ...(fxLine ? [fxLine] : []),
      {
        accountId: treasury.accountId,
        credit: totalOut,
        currency,
        exchangeRate: rate,
        memo: `صرف من ${treasury.nameAr}`,
        projectId,
      },
    ];

    const costCenterId = input.costCenterId ?? vendor.costCenterId ?? null;

    let je = await postJournalEntry({
      tx,
      date: payDate,
      costCenterId,
      reference: voucherNumber,
      narrationAr: `سند صرف ${voucherNumber} للمورد ${vendor.nameAr} من ${treasury.nameAr}`,
      narrationEn: `Payment Voucher ${voucherNumber} to ${vendor.nameEn || vendor.nameAr}`,
      sourceType: "VENDOR_PAYMENT",
      projectId,
      subProjectId,
      createdById: input.createdById,
      status: "POSTED",
      skipApprovalCheck: true,
      lines,
    });

    const qrVerificationHash = computeQrVerificationCode(
      `PV:${voucherNumber}|VND:${vendor.id}|AMT:${amountYER}|DATE:${payDate.toISOString().slice(0, 10)}`
    );

    let voucher = await tx.paymentVoucher.create({
      data: {
        tenantSlug: activePayTenantSlug,
        voucherNumber,
        date: payDate,
        vendorId: vendor.id,
        billId: input.billId ?? (allocList[0]?.billId ?? null),
        allocationsJson: allocList.length > 0 ? JSON.stringify(allocList) : null,
        unappliedAmount,
        treasuryId: treasury.id,
        amount,
        transferFee,
        currency,
        currencyCode: currency,
        exchangeRate: rate,
        foreignAmount: amount,
        baseAmount: amountYER,
        referenceNumber: trimmedRef,
        notes: input.notes || null,
        projectId,
        subProjectId,
        acquisitionCycleId,
        costCenterId,
        journalEntryId: je.id,
        qrVerificationHash,
        unappliedAccountCode: paymentUnappliedAccountCode,
      },
      include: { vendor: true, bill: true, treasury: true },
    });

    await tx.journalEntry.update({ where: { id: je.id }, data: { sourceId: voucher.id } });

    const approval = await evaluateAndRouteApprovalTx(tx, {
      module: "TREASURY",
      actionType: "CREATE_AND_POST",
      targetType: "PaymentVoucher",
      targetId: voucher.id,
      documentNumber: voucherNumber,
      summaryAr: `اعتماد سند الصرف ${voucherNumber} للمورد ${vendor.nameAr}`,
      summaryEn: `Payment Voucher ${voucherNumber} to ${vendor.nameEn || vendor.nameAr}`,
      amountBase: amountYER,
      currencyCode: currency,
      afterSnapshot: { voucherNumber, amount, currency, amountYER },
      requestedById: input.createdById,
      skipApprovalCheck: input.skipApprovalCheck,
    });

    if (approval.requiresApproval) {
      je = await tx.journalEntry.update({
        where: { id: je.id },
        data: { status: "PENDING_APPROVAL", documentStatus: "PENDING_APPROVAL" },
        include: { lines: { include: { account: true } }, attachments: true },
      });
      voucher = { ...voucher, documentStatus: "PENDING_APPROVAL" };
    } else {
      for (const u of validatedBillUpdates) {
        await tx.vendorBill.update({
          where: { id: u.billId },
          data: {
            paidAmount: u.nextPaid,
            balanceDue: u.nextDue,
            status: u.nextStatus,
          },
        });
      }
      await tx.treasuryAccount.update({
        where: { id: treasury.id },
        data: {
          balance: dSub(treasury.balance, totalOutInTreasuryCurr, 4),
          balanceYER: dSub(treasury.balanceYER, totalOutYER, 4),
        },
      });
    }

    const actorId = await resolveActorId(tx, input.createdById);
    await tx.auditLog.create({
      data: {
        userId: actorId,
        action: approval.requiresApproval ? "CREATE" : "POST",
        entity: "PaymentVoucher",
        entityId: voucher.id,
        details: { voucherNumber, amount, currency, amountYER, treasuryId: treasury.id },
      },
    });

    return { voucher, journalEntry: je, approvalRequest: approval.request };
  });
}

/**
 * 3. Atomic Sales Invoice Posting:
 *    - Creates SalesInvoice
 *    - Posts balanced JournalEntry: DR Customer Receivable (1121xx), CR Harvest Sales Revenue (411xxx)
 */
export async function postSalesInvoice(input: PostSalesInvoiceInput) {
  return runAtomic(input.tx, async (tx) => {
    const customer = await tx.customer.findUnique({ where: { id: input.customerId } });
    if (!customer) throw new Error("CUSTOMER_NOT_FOUND");

    const rawProjId = input.projectId ? String(input.projectId).trim() : "";
    const project = rawProjId ? await tx.project.findUnique({ where: { id: rawProjId } }) : null;
    if (rawProjId && !project) throw new Error("PROJECT_NOT_FOUND");
    const resolvedProjectId = project?.id ?? null;

    const invoiceType = input.invoiceType || "INVOICE";
    const isCreditNote = invoiceType === "CREDIT_NOTE";
    const computedFromItems =
      input.items && input.items.length > 0
        ? input.items.reduce((sum, item) => {
          const mode = normalizeLinePricingMode(item.pricingMode);
          if (mode === "AMOUNT" && Number(item.requestedAmount) > 0) {
            return dAdd(sum, Number(item.requestedAmount), 4);
          }
          return dAdd(sum, dMul(Number(item.quantity), Number(item.unitPrice), 4), 4);
        }, 0)
        : 0;
    const rawAmount = round4(input.amount > 0 ? input.amount : computedFromItems);
    if (rawAmount <= 0) throw new Error("INVALID_INVOICE_AMOUNT");

    const currency = (input.currency || "YER").toUpperCase();
    const invDate = input.date ? new Date(input.date) : new Date();
    await assertCommercialPostingDateOpenTx(tx, invDate);
    const rate = await getExchangeRateToYER(tx, currency, invDate);
    const controlAccounts = await getControlAccountsTx(tx);
    const fulfillmentMode: DirectSalesFulfillmentMode =
      input.fulfillmentMode === "QUEUE_OUTBOUND_PICK"
        ? "QUEUE_OUTBOUND_PICK"
        : "DIRECT_COUNTER_DISPATCH";

    // Line-level / doc-level tax computation (VAT Output & WHT)
    // Line-level / doc-level tax computation (VAT Output & Sales WHT Receivable)
    let netAmount = 0;
    let taxAmount = 0;
    let whtAmount = 0;
    let grossAmount = 0;
    const salesVatByAccount = new Map<string, number>();
    const defaultOutputVatCode = controlAccounts.taxPayableAccount || "214101";

    const preparedItems: Array<{
      itemId: string | null;
      warehouseId: string | null;
      taxCodeId: string | null;
      description: string;
      unitId: string | null;
      quantity: number;
      unitPrice: number;
      netAmount: number;
      taxAmount: number;
      whtAmount: number;
      totalAmount: number;
      costOfGoodsSold: number;
    }> = [];
    const preparedLineUnits: PersistedSalesInvoiceLineUnit[] = [];

    if (input.items && input.items.length > 0) {
      for (let lineIdx = 0; lineIdx < input.items.length; lineIdx++) {
        const it = input.items[lineIdx];
        const codeUpper = String(it.unitCode || "").trim().toUpperCase();
        const isCustomOther = codeUpper === "OTHER";
        let resolvedUnitId = it.unitId ?? null;
        let resolvedUnitCode = codeUpper || "PIECE";
        let resolvedUnitLabel = String(it.unitLabel || "").trim();
        let resolvedFactor =
          it.factorToBase !== undefined && it.factorToBase !== null && Number(it.factorToBase) > 0
            ? round4(Number(it.factorToBase))
            : 0;
        let allowPartial = true;
        let stepQty = 1;
        let minOrderQty = 1;
        let catalogFallbackUnitPrice = 0;

        if (it.itemId) {
          const itemLookup = await tx.inventoryItem.findUnique({
            where: { id: it.itemId },
            include: { baseUnit: true, conversions: { include: { unit: true } } },
          });
          if (itemLookup) {
            const baseItemPrice = round2Decimal(toNum(itemLookup.retailPrice || itemLookup.wholesalePrice));
            if (isCustomOther) {
              resolvedUnitId = itemLookup.baseUnitId;
              resolvedUnitCode = "OTHER";
              resolvedUnitLabel = resolvedUnitLabel || "وحدة مخصصة";
              if (!(resolvedFactor > 0)) resolvedFactor = 1;
              catalogFallbackUnitPrice = round2Decimal(dMul(baseItemPrice, resolvedFactor, 4));
              const div = resolveItemUnitDivisibility({ item: itemLookup });
              allowPartial = div.allowPartial;
              stepQty = div.stepQty;
              minOrderQty = div.minOrderQty;
            } else {
              const matchedConv =
                (resolvedUnitId
                  ? itemLookup.conversions.find((c) => c.unitId === resolvedUnitId)
                  : undefined) ||
                (codeUpper
                  ? itemLookup.conversions.find(
                    (c) =>
                      String(c.unitCode || c.unit?.code || "").toUpperCase() === codeUpper
                  )
                  : undefined);
              if (matchedConv) {
                resolvedUnitId = matchedConv.unitId;
                resolvedUnitCode = String(matchedConv.unitCode || matchedConv.unit?.code || codeUpper || "CARTON").toUpperCase();
                resolvedUnitLabel =
                  resolvedUnitLabel ||
                  matchedConv.unitName ||
                  matchedConv.customUnitLabel ||
                  matchedConv.unit?.nameAr ||
                  "كرتون";
                if (!(resolvedFactor > 0)) {
                  const multVal = toNum(matchedConv.multiplierToBase);
                  const cf = multVal > 0 && multVal !== 1 ? multVal : toNum(matchedConv.factorToBase);
                  resolvedFactor = cf > 0 ? round4(cf) : 1;
                }
                catalogFallbackUnitPrice = round2Decimal(
                  toNum(matchedConv.bulkUnitPrice ?? matchedConv.sellPrice ?? itemLookup.wholesalePrice ?? itemLookup.retailPrice)
                );
                const div = resolveItemUnitDivisibility({ item: itemLookup, conversion: matchedConv });
                allowPartial = div.allowPartial;
                stepQty = div.stepQty;
                minOrderQty = div.minOrderQty;
              } else if (
                !codeUpper ||
                itemLookup.baseUnit?.code?.toUpperCase() === codeUpper ||
                resolvedUnitId === itemLookup.baseUnitId
              ) {
                resolvedUnitId = itemLookup.baseUnitId;
                resolvedUnitCode = String(itemLookup.baseUnit?.code || "PIECE").toUpperCase();
                resolvedUnitLabel = resolvedUnitLabel || itemLookup.baseUnit?.nameAr || "حبة";
                if (!(resolvedFactor > 0)) resolvedFactor = 1;
                catalogFallbackUnitPrice = baseItemPrice;
                const div = resolveItemUnitDivisibility({ item: itemLookup });
                allowPartial = div.allowPartial;
                stepQty = div.stepQty;
                minOrderQty = div.minOrderQty;
              } else {
                const tenantUom = await tx.unitOfMeasure.findFirst({
                  where: { code: codeUpper },
                  select: { id: true, code: true, nameAr: true },
                });
                resolvedUnitId = tenantUom?.id ?? resolvedUnitId ?? itemLookup.baseUnitId;
                resolvedUnitCode = tenantUom?.code || codeUpper;
                resolvedUnitLabel = resolvedUnitLabel || tenantUom?.nameAr || codeUpper;
                if (!(resolvedFactor > 0)) resolvedFactor = 1;
                catalogFallbackUnitPrice = round2Decimal(dMul(baseItemPrice, resolvedFactor, 4));
                const div = resolveItemUnitDivisibility({ item: itemLookup });
                allowPartial = div.allowPartial;
                stepQty = div.stepQty;
                minOrderQty = div.minOrderQty;
              }
            }
          }
        } else {
          // Manual non-stock line: resolve tenant UOM by code if not OTHER
          if (!isCustomOther && !resolvedUnitId && codeUpper) {
            const tenantUom = await tx.unitOfMeasure.findFirst({
              where: { code: codeUpper },
              select: { id: true, code: true, nameAr: true },
            });
            if (tenantUom) {
              resolvedUnitId = tenantUom.id;
              resolvedUnitCode = tenantUom.code;
              resolvedUnitLabel = resolvedUnitLabel || tenantUom.nameAr;
            }
          }
          if (!resolvedUnitLabel) {
            resolvedUnitLabel = isCustomOther ? "وحدة مخصصة" : resolvedUnitCode === "CARTON" ? "كرتون" : "حبة";
          }
          if (!(resolvedFactor > 0)) resolvedFactor = 1;
        }

        if (!(resolvedFactor > 0)) resolvedFactor = 1;
        if (!resolvedUnitLabel) resolvedUnitLabel = "حبة";

        const pricingMode = normalizeLinePricingMode(it.pricingMode);
        const preservedUnitPrice =
          Number(it.unitPrice) > 0 ? round2Decimal(Number(it.unitPrice)) : catalogFallbackUnitPrice;
        let finalQty = round4(Number(it.quantity) || 0);
        let finalRequestedAmount: number | null = null;
        let lineBase = round4(dMul(finalQty, preservedUnitPrice, 4));

        if (pricingMode === "AMOUNT") {
          const calc = resolveLineAmountPricing({
            pricingMode: "AMOUNT",
            unitPrice: preservedUnitPrice,
            requestedAmount: it.requestedAmount,
            factorToBase: resolvedFactor,
            allowPartial,
            stepQty,
            minOrderQty,
          });
          if (!calc.ok) {
            throw new Error(calc.error);
          }
          finalQty = calc.derivedQty;
          finalRequestedAmount = calc.requestedAmount;
          lineBase = calc.effectiveLineTotal;
        } else if (finalQty > 0 && !allowPartial && Math.abs(finalQty - Math.round(finalQty)) > 1e-4) {
          throw new Error(
            "ITEM_NOT_DIVISIBLE: هذا الصنف/الوحدة غير قابل للتجزئة — يرجى إدخال كمية صحيحة."
          );
        }

        const taxBreak = await computeDocumentTaxTx(tx, {
          baseAmount: lineBase,
          taxCodeId: it.taxCodeId ?? input.taxCodeId,
          whtCodeId: it.whtCodeId ?? input.whtCodeId,
          taxInclusive: input.taxInclusive,
          asOfDate: invDate,
        });
        netAmount = dAdd(netAmount, taxBreak.netAmount, 4);
        taxAmount = dAdd(taxAmount, taxBreak.taxAmount, 4);
        whtAmount = dAdd(whtAmount, taxBreak.whtAmount, 4);
        grossAmount = dAdd(grossAmount, taxBreak.grossAmount, 4);
        if (taxBreak.taxAmount > 0.0001) {
          const sVatCode = taxBreak.salesTaxAccountCode || defaultOutputVatCode;
          salesVatByAccount.set(sVatCode, dAdd(salesVatByAccount.get(sVatCode) ?? 0, taxBreak.taxAmount, 4));
        }

        preparedLineUnits.push({
          lineIndex: lineIdx,
          itemId: it.itemId ?? null,
          unitId: resolvedUnitId,
          unitCode: resolvedUnitCode,
          unitLabel: resolvedUnitLabel,
          factorToBase: resolvedFactor,
          pricingMode,
          requestedAmount: finalRequestedAmount,
        });

        preparedItems.push({
          itemId: it.itemId ?? null,
          warehouseId: it.warehouseId ?? null,
          taxCodeId: it.taxCodeId ?? input.taxCodeId ?? null,
          description: it.description || "صنف مبيعات",
          unitId: resolvedUnitId,
          quantity: finalQty,
          unitPrice: preservedUnitPrice,
          netAmount: taxBreak.netAmount,
          taxAmount: taxBreak.taxAmount,
          whtAmount: taxBreak.whtAmount,
          totalAmount: taxBreak.grossAmount,
          costOfGoodsSold: 0,
        });
      }
    } else {
      const docTax = await computeDocumentTaxTx(tx, {
        baseAmount: rawAmount,
        taxCodeId: input.taxCodeId,
        whtCodeId: input.whtCodeId,
        taxInclusive: input.taxInclusive,
        asOfDate: invDate,
      });
      netAmount = docTax.netAmount;
      taxAmount = docTax.taxAmount;
      whtAmount = docTax.whtAmount;
      grossAmount = docTax.grossAmount;
      if (docTax.taxAmount > 0.0001) {
        const sVatCode = docTax.salesTaxAccountCode || defaultOutputVatCode;
        salesVatByAccount.set(sVatCode, docTax.taxAmount);
      }
    }

    const totalAmount = round4(grossAmount);
    const receivableFromCustomer = round4(dSub(totalAmount, whtAmount, 4));

    // Validate multi-invoice allocations for Sales CREDIT_NOTE
    const invoiceAllocList: Array<{ invoiceId: string; amount: number }> = [];
    let unappliedInvCredit = 0;
    if (isCreditNote) {
      const requestedAllocs =
        input.allocations && input.allocations.length > 0
          ? input.allocations.filter((a) => a.invoiceId && Number(a.amount) > 0)
          : [];
      if (requestedAllocs.length > 0) {
        const totalAlloc = requestedAllocs.reduce((s, a) => dAdd(s, Number(a.amount), 4), 0);
        if (totalAlloc > receivableFromCustomer + 0.01) {
          throw new Error(
            `OVER_ALLOCATION: إجمالي توزيع الإشعار الدائن (${totalAlloc}) يتجاوز قيمته (${receivableFromCustomer}).`
          );
        }
        for (const alloc of requestedAllocs) {
          const origInv = await tx.salesInvoice.findUnique({ where: { id: alloc.invoiceId } });
          if (!origInv) throw new Error(`INVOICE_NOT_FOUND:${alloc.invoiceId}`);
          if (origInv.customerId !== customer.id) throw new Error("INVOICE_CUSTOMER_MISMATCH");
          if (origInv.status === "VOIDED" || origInv.documentStatus === "VOIDED" || origInv.invoiceType === "CREDIT_NOTE") {
            throw new Error(`INVALID_ALLOCATION_TARGET:${origInv.invoiceNumber}`);
          }
          if (Number(alloc.amount) > toNum(origInv.balanceDue) + 0.01) {
            throw new Error(
              `ALLOCATION_EXCEEDS_BALANCE_DUE: المبلغ الموزع (${alloc.amount}) يتجاوز الرصيد المستحق على الفاتورة ${origInv.invoiceNumber} (${toNum(origInv.balanceDue)}).`
            );
          }
          invoiceAllocList.push({ invoiceId: origInv.id, amount: round4(Number(alloc.amount)) });
        }
        unappliedInvCredit = Math.max(0, dSub(receivableFromCustomer, totalAlloc, 4));
      } else if (input.originalInvoiceId) {
        const origInv = await tx.salesInvoice.findUnique({ where: { id: input.originalInvoiceId } });
        if (origInv && origInv.status !== "VOIDED" && toNum(origInv.balanceDue) > 0.005) {
          const applyAmt = Math.min(receivableFromCustomer, toNum(origInv.balanceDue));
          invoiceAllocList.push({ invoiceId: origInv.id, amount: round4(applyAmt) });
          unappliedInvCredit = Math.max(0, dSub(receivableFromCustomer, applyAmt, 4));
        } else {
          unappliedInvCredit = receivableFromCustomer;
        }
      } else {
        unappliedInvCredit = receivableFromCustomer;
      }
    }

    // Step 2.3: Enforce Customer.creditLimit before issuing credit exposure
    const creditLimit = toNum(customer.creditLimit);
    if (!isCreditNote && creditLimit > 0 && !input.overrideCreditLimit) {
      const openInvoices = await tx.salesInvoice.findMany({
        where: {
          customerId: customer.id,
          balanceDue: { gt: 0 },
          status: { notIn: ["VOIDED", "DRAFT"] },
          documentStatus: { notIn: ["VOIDED", "DRAFT"] },
          invoiceType: { not: "CREDIT_NOTE" },
        },
        select: { balanceDue: true, exchangeRate: true },
      });
      const existingArBase = openInvoices.reduce(
        (s, inv) => dAdd(s, dMul(toNum(inv.balanceDue), toNum(inv.exchangeRate) || 1, 4), 4),
        0
      );
      const immediatePaidBase = dMul(Math.max(0, Number(input.creditPaidImmediate) || 0), rate, 4);
      const newArExposureBase = Math.max(0, dSub(dMul(receivableFromCustomer, rate, 4), immediatePaidBase, 4));
      if (newArExposureBase > 0.005 && dAdd(existingArBase, newArExposureBase, 4) > creditLimit + 0.01) {
        throw new Error(
          `CREDIT_LIMIT_EXCEEDED: تجاوز العميل (${customer.nameAr}) حد الائتمان المسموح (${creditLimit.toLocaleString("en-US")}). الرصيد المفتوح + الفاتورة الجديدة = ${dAdd(existingArBase, newArExposureBase, 2).toLocaleString("en-US")}.`
        );
      }
    }

    const invoiceNumber = await nextSequenceCode(tx, "salesInvoice", "INV", invDate);
    const defaultRevenueCode = isCreditNote
      ? controlAccounts.salesReturnsAccount || "411401"
      : mapProjectIdToSalesRevenueCode(project?.id);
    const revenueAccount = await resolveOrCreatePostingAccountTx(tx, {
      accountId: isCreditNote ? null : input.revenueAccountId,
      accountCode: isCreditNote ? controlAccounts.salesReturnsAccount || "411401" : input.revenueAccountCode,
      customAccount: input.customAccount,
      fallbackDefaultCode: defaultRevenueCode,
      userId: input.createdById,
    });

    const costCenterId = input.costCenterId ?? project?.costCenterId ?? customer.costCenterId ?? null;
    const invLines: JournalLineInput[] = [];

    if (!isCreditNote) {
      invLines.push({
        accountId: customer.accountId,
        debit: receivableFromCustomer,
        currency,
        exchangeRate: rate,
        memo: `ذمة مدينة - ${customer.nameAr}`,
        projectId: resolvedProjectId,
        subProjectId: input.subProjectId ?? null,
        harvestCycleId: input.harvestCycleId ?? null,
      });
      let whtRecAccountId: string | null = null;
      if (whtAmount > 0.005) {
        const whtRecAcc = await ensureControlAccountTx(tx, controlAccounts.whtReceivableAccount || "114401", {
          nameAr: "ضريبة استقطاع من المنبع لدى العملاء",
          nameEn: "Withholding Tax Receivable",
          type: "ASSET",
          parentCode: "114400",
        });
        whtRecAccountId = whtRecAcc.id;
      }
      if (whtAmount > 0.005 && whtRecAccountId) {
        invLines.push({
          accountId: whtRecAccountId,
          debit: whtAmount,
          currency,
          exchangeRate: rate,
          memo: `ضريبة مستقطعة لدى العميل - ${invoiceNumber}`,
          projectId: resolvedProjectId,
          subProjectId: input.subProjectId ?? null,
          harvestCycleId: input.harvestCycleId ?? null,
        });
      }
      invLines.push({
        accountId: revenueAccount.id,
        credit: netAmount,
        currency,
        exchangeRate: rate,
        memo: input.notes || (project ? `إيراد مبيعات ${project.nameAr}` : `إيراد مبيعات - ${customer.nameAr}`),
        projectId: resolvedProjectId,
        subProjectId: input.subProjectId ?? null,
        harvestCycleId: input.harvestCycleId ?? null,
      });
      for (const [sVatCode, amt] of salesVatByAccount.entries()) {
        if (amt > 0.005) {
          invLines.push({
            accountCode: sVatCode,
            credit: round4(amt),
            currency,
            exchangeRate: rate,
            memo: `ضريبة مخرجات مبيعات - ${invoiceNumber}`,
            projectId: resolvedProjectId,
            subProjectId: input.subProjectId ?? null,
            harvestCycleId: input.harvestCycleId ?? null,
          });
        }
      }
    } else {
      // Sales Credit Note: DR Sales Returns (411401) + DR VAT Payable, CR Customer AR
      let whtRecAccountId: string | null = null;
      if (whtAmount > 0.005) {
        const whtRecAcc = await ensureControlAccountTx(tx, controlAccounts.whtReceivableAccount || "114401", {
          nameAr: "ضريبة استقطاع من المنبع لدى العملاء",
          nameEn: "Withholding Tax Receivable",
          type: "ASSET",
          parentCode: "114400",
        });
        whtRecAccountId = whtRecAcc.id;
      }
      invLines.push({
        accountId: revenueAccount.id,
        debit: netAmount,
        currency,
        exchangeRate: rate,
        memo: input.notes || `مردودات / إشعار دائن مبيعات ${invoiceNumber}`,
        projectId: resolvedProjectId,
        subProjectId: input.subProjectId ?? null,
        harvestCycleId: input.harvestCycleId ?? null,
      });
      for (const [sVatCode, amt] of salesVatByAccount.entries()) {
        if (amt > 0.005) {
          invLines.push({
            accountCode: sVatCode,
            debit: round4(amt),
            currency,
            exchangeRate: rate,
            memo: `عكس ضريبة مخرجات - ${invoiceNumber}`,
            projectId: resolvedProjectId,
            subProjectId: input.subProjectId ?? null,
            harvestCycleId: input.harvestCycleId ?? null,
          });
        }
      }
      if (whtAmount > 0.005 && whtRecAccountId) {
        invLines.push({
          accountId: whtRecAccountId,
          credit: whtAmount,
          currency,
          exchangeRate: rate,
          memo: `عكس ضريبة مستقطعة لدى العميل - ${invoiceNumber}`,
          projectId: resolvedProjectId,
          subProjectId: input.subProjectId ?? null,
          harvestCycleId: input.harvestCycleId ?? null,
        });
      }
      invLines.push({
        accountId: customer.accountId,
        credit: receivableFromCustomer,
        currency,
        exchangeRate: rate,
        memo: `تخفيض ذمة عميل (إشعار دائن) - ${customer.nameAr}`,
        projectId: resolvedProjectId,
        subProjectId: input.subProjectId ?? null,
        harvestCycleId: input.harvestCycleId ?? null,
      });
    }

    let je = await postJournalEntry({
      tx,
      date: invDate,
      costCenterId,
      reference: invoiceNumber,
      narrationAr: `${isCreditNote ? "إشعار دائن مبيعات" : invoiceType === "DEBIT_NOTE" ? "إشعار مدين مبيعات" : "فاتورة مبيعات"} ${invoiceNumber} للعميل ${customer.nameAr}${project ? ` (${project.nameAr})` : ""}`,
      narrationEn: `Sales ${invoiceType} ${invoiceNumber} - ${customer.nameEn || customer.nameAr}`,
      sourceType: "SALES_INVOICE",
      projectId: resolvedProjectId,
      subProjectId: input.subProjectId ?? null,
      createdById: input.createdById,
      status: "POSTED",
      skipApprovalCheck: true,
      lines: invLines,
    });

    const qrVerificationHash = computeQrVerificationCode(
      `INV:${invoiceNumber}|CUST:${customer.nameAr}|AMT:${receivableFromCustomer}`
    );

    const activeTenantSlug = (input.tenantSlug || getActiveTenantSlug() || "default").trim().toLowerCase() || "default";

    const invoice = await tx.salesInvoice.create({
      data: {
        tenantSlug: activeTenantSlug,
        invoiceNumber,
        invoiceType,
        originalInvoiceId: input.originalInvoiceId ?? (invoiceAllocList[0]?.invoiceId ?? null),
        allocationsJson:
          invoiceAllocList.length > 0
            ? JSON.stringify(invoiceAllocList)
            : !isCreditNote &&
              (preparedLineUnits.length > 0 ||
                Boolean(input.walkInBuyer?.name || input.walkInBuyer?.phone || input.walkInBuyer?.isWalkInCashGuest))
              ? JSON.stringify({
                __kind: "INVOICE_LINE_UNITS_V1",
                lineUnits: preparedLineUnits,
                ...(input.walkInBuyer &&
                  (input.walkInBuyer.name || input.walkInBuyer.phone || input.walkInBuyer.isWalkInCashGuest)
                  ? {
                    walkInBuyer: {
                      name: String(input.walkInBuyer.name || "").trim(),
                      phone: String(input.walkInBuyer.phone || "").trim(),
                      isWalkInCashGuest: Boolean(input.walkInBuyer.isWalkInCashGuest),
                    },
                  }
                  : {}),
              })
              : null,
        unappliedAmount: isCreditNote ? unappliedInvCredit : 0,
        sequenceNumber: input.sequenceNumber ?? null,
        dailyBatchLabel: input.dailyBatchLabel ?? null,
        salesOfficerId: input.salesOfficerId ?? null,
        salesOfficerTitle: input.salesOfficerTitle ?? null,
        revenueAccountCode: revenueAccount.code,
        treasuryAccountId: input.treasuryAccountId ?? null,
        customerId: customer.id,
        projectId: resolvedProjectId,
        subProjectId: input.subProjectId ?? null,
        harvestCycleId: input.harvestCycleId ?? null,
        date: invDate,
        dueDate: input.dueDate ? new Date(input.dueDate) : invDate,
        subTotal: netAmount,
        taxAmount,
        whtAmount,
        totalAmount: receivableFromCustomer,
        paidAmount: isCreditNote ? receivableFromCustomer : 0,
        balanceDue: isCreditNote ? 0 : receivableFromCustomer,
        status: isCreditNote ? "PAID" : "POSTED",
        currency,
        currencyCode: currency,
        exchangeRate: rate,
        foreignAmount: receivableFromCustomer,
        baseAmount: dMul(receivableFromCustomer, rate, 4),
        notes: input.notes || null,
        costCenterId,
        journalEntryId: je.id,
        cogsJournalEntryId: null,
        qrVerificationHash,
        ...(preparedItems.length > 0 ? { items: { create: preparedItems } } : {}),
      },
      include: { customer: true, project: true, harvestCycle: true, items: true },
    });

    await tx.journalEntry.update({ where: { id: je.id }, data: { sourceId: invoice.id } });

    const approval = await evaluateAndRouteApprovalTx(tx, {
      module: "SALES",
      actionType: "CREATE_AND_POST",
      targetType: "SalesInvoice",
      targetId: invoice.id,
      documentNumber: invoice.invoiceNumber,
      summaryAr: `اعتماد فاتورة مبيعات ${invoice.invoiceNumber} - ${customer.nameAr}`,
      summaryEn: `Sales Invoice ${invoice.invoiceNumber} - ${customer.nameEn || customer.nameAr}`,
      amountBase: dMul(receivableFromCustomer, rate, 4),
      currencyCode: currency,
      afterSnapshot: { invoiceNumber: invoice.invoiceNumber, totalAmount: receivableFromCustomer, currency },
      requestedById: input.createdById,
      skipApprovalCheck: input.skipApprovalCheck,
    });

    let queuedOutboundOrder: { id: string; outboundNumber: string; warehouseId: string; status: string } | null = null;
    if (approval.requiresApproval) {
      je = await tx.journalEntry.update({
        where: { id: je.id },
        data: { status: "PENDING_APPROVAL", documentStatus: "PENDING_APPROVAL" },
        include: { lines: { include: { account: true } }, attachments: true },
      });
      await tx.salesInvoice.update({
        where: { id: invoice.id },
        data: { status: "PENDING_APPROVAL", documentStatus: "PENDING_APPROVAL" },
      });
    } else {
      // Defer Inventory Stock Deduction & COGS JE until invoice is approved!
      if (!isCreditNote && preparedItems.some((it) => Boolean(it.itemId))) {
        const defaultWh = await tx.warehouse.findFirst({ orderBy: { isDefault: "desc" } });

        if (fulfillmentMode === "QUEUE_OUTBOUND_PICK") {
          // Stage reservation inside StockBalance (`reservedBaseQty`) & queue CommercialOutboundOrder for /api/ops/outbound
          const outboundLines: Array<{
            requestLineId: string;
            itemId: string;
            sku: string;
            itemTitle: string;
            requestedQty: number;
            requestedBaseQty: number;
            pickedBaseQty: number;
            unitId: string;
            multiplierToBase: number;
            warehouseId: string;
          }> = [];
          let primaryWhId = defaultWh?.id || "";

          for (let i = 0; i < invoice.items.length; i++) {
            const dbItem = invoice.items[i];
            if (!dbItem.itemId) continue;
            const itemRec = await tx.inventoryItem.findUnique({
              where: { id: dbItem.itemId },
              include: { conversions: true },
            });
            if (!itemRec || itemRec.itemType === "SERVICE") continue;
            const targetWhId = dbItem.warehouseId || itemRec.defaultWarehouseId || defaultWh?.id;
            if (!targetWhId) continue;
            if (!primaryWhId) primaryWhId = targetWhId;

            const explicitLineUnit = preparedLineUnits[i];
            let factor =
              explicitLineUnit && explicitLineUnit.factorToBase > 0
                ? explicitLineUnit.factorToBase
                : 1;
            if (
              !(explicitLineUnit && explicitLineUnit.factorToBase > 0) &&
              dbItem.unitId &&
              dbItem.unitId !== itemRec.baseUnitId
            ) {
              const conv = itemRec.conversions.find((c) => c.unitId === dbItem.unitId);
              if (conv && Number(conv.factorToBase) > 0) factor = Number(conv.factorToBase);
            }
            const qtyBase = convertToBaseQty(toNum(dbItem.quantity), factor);
            await reserveStockBucketTx(tx, {
              tenantSlug: activeTenantSlug,
              itemId: itemRec.id,
              warehouseId: targetWhId,
              qtyBase,
              postingDate: invDate,
              referenceId: invoiceNumber,
              actor: {
                userId: input.createdById ?? null,
                userDisplay: input.salesOfficerTitle || "مسؤول المبيعات",
                userRole: "SALES",
              },
            });
            outboundLines.push({
              requestLineId: dbItem.id,
              itemId: itemRec.id,
              sku: itemRec.sku,
              itemTitle: dbItem.description || itemRec.nameAr,
              requestedQty: toNum(dbItem.quantity),
              requestedBaseQty: qtyBase,
              pickedBaseQty: 0,
              unitId: dbItem.unitId || itemRec.baseUnitId,
              multiplierToBase: factor,
              warehouseId: targetWhId,
            });
          }

          if (outboundLines.length > 0 && primaryWhId) {
            const outYear = invDate.getUTCFullYear();
            const outCount = await tx.commercialOutboundOrder.count({
              where: { tenantSlug: activeTenantSlug },
            });
            let outSeq = outCount + 1;
            let outboundNumber = `OUT-${outYear}-${String(outSeq).padStart(4, "0")}`;
            while (await tx.commercialOutboundOrder.findUnique({ where: { outboundNumber } })) {
              outSeq++;
              outboundNumber = `OUT-${outYear}-${String(outSeq).padStart(4, "0")}`;
            }
            const createdOut = await tx.commercialOutboundOrder.create({
              data: {
                tenantSlug: activeTenantSlug,
                outboundNumber,
                requestId: invoice.id,
                warehouseId: primaryWhId,
                status: "pending_pick",
                linesJson: JSON.stringify(outboundLines),
                notes: `تجهيز وصرف مباشر لفاتورة المبيعات ${invoiceNumber} (${customer.nameAr})`,
              },
            });
            queuedOutboundOrder = {
              id: createdOut.id,
              outboundNumber: createdOut.outboundNumber,
              warehouseId: createdOut.warehouseId,
              status: createdOut.status,
            };
          }
        } else {
          const cogsGlLines: JournalLineInput[] = [];

          for (let i = 0; i < invoice.items.length; i++) {
            const dbItem = invoice.items[i];
            if (!dbItem.itemId) continue;
            const itemRec = await tx.inventoryItem.findUnique({
              where: { id: dbItem.itemId },
              include: { conversions: true },
            });
            if (!itemRec || itemRec.itemType === "SERVICE") continue;
            const targetWhId = dbItem.warehouseId || itemRec.defaultWarehouseId || defaultWh?.id;
            if (!targetWhId) continue;

            const explicitLineUnit = preparedLineUnits[i];
            let factor =
              explicitLineUnit && explicitLineUnit.factorToBase > 0
                ? explicitLineUnit.factorToBase
                : 1;
            if (
              !(explicitLineUnit && explicitLineUnit.factorToBase > 0) &&
              dbItem.unitId &&
              dbItem.unitId !== itemRec.baseUnitId
            ) {
              const conv = itemRec.conversions.find((c) => c.unitId === dbItem.unitId);
              if (conv && Number(conv.factorToBase) > 0) factor = Number(conv.factorToBase);
            }
            const qtyBase = convertToBaseQty(toNum(dbItem.quantity), factor);
            const consumed = await consumeStockLayersOutTx(tx, {
              itemId: itemRec.id,
              warehouseId: targetWhId,
              enteredQty: toNum(dbItem.quantity),
              enteredUnitId: dbItem.unitId || itemRec.baseUnitId,
              factorToBase: factor,
              qtyBase,
              movementType: "SALE_OUT",
              referenceType: "INVOICE",
              referenceId: invoiceNumber,
              projectId: resolvedProjectId,
              costCenterId,
              date: invDate,
              postGl: false,
            });
            await tx.salesInvoiceItem.update({
              where: { id: dbItem.id },
              data: { costOfGoodsSold: consumed.totalCost },
            });

            if (consumed.totalCost > 0.005) {
              cogsGlLines.push({
                ...(itemRec.cogsAccountId
                  ? { accountId: itemRec.cogsAccountId }
                  : { accountCode: controlAccounts.cogsInventoryAccount || controlAccounts.cogsAccount || "512201" }),
                debit: consumed.totalCost,
                projectId: resolvedProjectId,
                subProjectId: input.subProjectId ?? null,
                memo: `تكلفة مبيعات ${itemRec.nameAr} (${invoiceNumber})`,
              });
              cogsGlLines.push({
                ...(itemRec.inventoryAccountId
                  ? { accountId: itemRec.inventoryAccountId }
                  : {
                    accountCode:
                      itemRec.itemType === "CONSUMABLE"
                        ? controlAccounts.inventoryInputsAccount || "113201"
                        : controlAccounts.inventoryAssetAccount || "113101",
                  }),
                credit: consumed.totalCost,
                projectId: resolvedProjectId,
                subProjectId: input.subProjectId ?? null,
                memo: `تخفيض مخزون ${itemRec.nameAr} (${invoiceNumber})`,
              });
            }
          }

          if (cogsGlLines.length >= 2) {
            const cogsJe = await postJournalEntry({
              tx,
              date: invDate,
              costCenterId,
              reference: `COGS-${invoiceNumber}`,
              narrationAr: `تكلفة مبيعات المخزون - ${invoiceNumber}`,
              narrationEn: `Inventory COGS - ${invoiceNumber}`,
              sourceType: "SALES_INVOICE",
              projectId: resolvedProjectId,
              subProjectId: input.subProjectId ?? null,
              createdById: input.createdById,
              status: "POSTED",
              skipApprovalCheck: true,
              lines: cogsGlLines,
            });
            await tx.salesInvoice.update({
              where: { id: invoice.id },
              data: { cogsJournalEntryId: cogsJe.id },
            });
          }
        }
      }

      // Symmetric stock return + COGS reversal for Sales CREDIT_NOTE with item lines
      if (isCreditNote && preparedItems.some((it) => Boolean(it.itemId))) {
        const defaultWh = await tx.warehouse.findFirst({ orderBy: { isDefault: "desc" } });
        const returnCogsLines: JournalLineInput[] = [];

        for (let i = 0; i < invoice.items.length; i++) {
          const dbItem = invoice.items[i];
          if (!dbItem.itemId) continue;
          const itemRec = await tx.inventoryItem.findUnique({
            where: { id: dbItem.itemId },
            include: { conversions: true },
          });
          if (!itemRec || itemRec.itemType === "SERVICE") continue;
          const targetWhId = dbItem.warehouseId || itemRec.defaultWarehouseId || defaultWh?.id;
          if (!targetWhId) continue;

          const explicitLineUnit = preparedLineUnits[i];
          let factor =
            explicitLineUnit && explicitLineUnit.factorToBase > 0
              ? explicitLineUnit.factorToBase
              : 1;
          if (
            !(explicitLineUnit && explicitLineUnit.factorToBase > 0) &&
            dbItem.unitId &&
            dbItem.unitId !== itemRec.baseUnitId
          ) {
            const conv = itemRec.conversions.find((c) => c.unitId === dbItem.unitId);
            if (conv && Number(conv.factorToBase) > 0) factor = Number(conv.factorToBase);
          }
          const qtyBase = convertToBaseQty(toNum(dbItem.quantity), factor);
          const bal = await tx.stockBalance.findUnique({
            where: { itemId_warehouseId: { itemId: itemRec.id, warehouseId: targetWhId } },
          });
          const unitCostBase =
            toNum(bal?.avgUnitCostBase) > 0
              ? toNum(bal?.avgUnitCostBase)
              : toNum(itemRec.purchasePrice);
          const restoredCost = round4(dMul(qtyBase, unitCostBase, 4));

          await recordStockLayerInTx(tx, {
            itemId: itemRec.id,
            warehouseId: targetWhId,
            enteredQty: toNum(dbItem.quantity),
            enteredUnitId: dbItem.unitId || itemRec.baseUnitId,
            factorToBase: factor,
            qtyBase,
            unitCostBase,
            movementType: "RETURN_IN",
            referenceType: "CREDIT_NOTE",
            referenceId: invoiceNumber,
            projectId: resolvedProjectId,
            costCenterId,
            notes: `مرتجع مبيعات - إشعار دائن ${invoiceNumber}`,
            date: invDate,
            postGl: false,
            createdById: input.createdById,
          });

          if (restoredCost > 0.005) {
            await tx.salesInvoiceItem.update({
              where: { id: dbItem.id },
              data: { costOfGoodsSold: restoredCost },
            });
            returnCogsLines.push({
              ...(itemRec.inventoryAccountId
                ? { accountId: itemRec.inventoryAccountId }
                : {
                  accountCode:
                    itemRec.itemType === "CONSUMABLE"
                      ? controlAccounts.inventoryInputsAccount || "113201"
                      : controlAccounts.inventoryAssetAccount || "113101",
                }),
              debit: restoredCost,
              projectId: resolvedProjectId,
              subProjectId: input.subProjectId ?? null,
              memo: `استرداد مخزون مرتجع مبيعات ${itemRec.nameAr} (${invoiceNumber})`,
            });
            returnCogsLines.push({
              ...(itemRec.cogsAccountId
                ? { accountId: itemRec.cogsAccountId }
                : { accountCode: controlAccounts.cogsInventoryAccount || controlAccounts.cogsAccount || "512201" }),
              credit: restoredCost,
              projectId: resolvedProjectId,
              subProjectId: input.subProjectId ?? null,
              memo: `عكس تكلفة مبيعات لمرتجع ${itemRec.nameAr} (${invoiceNumber})`,
            });
          }
        }

        if (returnCogsLines.length >= 2) {
          const retCogsJe = await postJournalEntry({
            tx,
            date: invDate,
            costCenterId,
            reference: `COGS-RET-${invoiceNumber}`,
            narrationAr: `عكس تكلفة مبيعات لمرتجع - ${invoiceNumber}`,
            narrationEn: `Inventory COGS Reversal - ${invoiceNumber}`,
            sourceType: "SALES_INVOICE",
            projectId: resolvedProjectId,
            subProjectId: input.subProjectId ?? null,
            createdById: input.createdById,
            status: "POSTED",
            skipApprovalCheck: true,
            lines: returnCogsLines,
          });
          await tx.salesInvoice.update({
            where: { id: invoice.id },
            data: { cogsJournalEntryId: retCogsJe.id },
          });
        }
      }

      if (isCreditNote && invoiceAllocList.length > 0) {
        for (const alloc of invoiceAllocList) {
          const origInv = await tx.salesInvoice.findUnique({ where: { id: alloc.invoiceId } });
          if (origInv && origInv.status !== "VOIDED") {
            const nextPaid = dAdd(toNum(origInv.paidAmount), alloc.amount, 4);
            const nextDue = Math.max(0, dSub(toNum(origInv.totalAmount), nextPaid, 4));
            await tx.salesInvoice.update({
              where: { id: origInv.id },
              data: {
                paidAmount: nextPaid,
                balanceDue: nextDue,
                status: nextDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
              },
            });
          }
        }
      }
    }

    const finalInvoice = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: invoice.id },
      include: { customer: true, project: true, harvestCycle: true, items: true },
    });

    return {
      invoice: finalInvoice,
      lineUnits: preparedLineUnits,
      journalEntry: je,
      cogsJournalEntryId: finalInvoice.cogsJournalEntryId,
      outboundOrder: queuedOutboundOrder,
      approvalRequest: approval.request,
    };
  });
}

/**
 * 4. Atomic Customer Receipt Posting:
 *    - Updates SalesInvoice & TreasuryAccount balance
 *    - Posts balanced JournalEntry: DR Treasury (1111xx / 1112xx), CR Customer Receivable (1121xx)
 */
export async function postCustomerReceipt(input: PostCustomerReceiptInput) {
  return runAtomic(input.tx, async (tx) => {
    const customer = await tx.customer.findUnique({ where: { id: input.customerId } });
    if (!customer) throw new Error("CUSTOMER_NOT_FOUND");

    if (!isSqliteRuntime()) {
      await tx.$queryRawUnsafe(
        `SELECT id FROM "TreasuryAccount" WHERE id = $1 FOR UPDATE`,
        input.treasuryId
      );
    }
    const treasury = await tx.treasuryAccount.findUnique({ where: { id: input.treasuryId } });
    if (!treasury) throw new Error("TREASURY_NOT_FOUND");

    const amount = round4(input.amount);
    if (amount <= 0) throw new Error("INVALID_RECEIPT_AMOUNT");

    const rcpDate = input.date ? new Date(input.date) : new Date();
    await assertCommercialPostingDateOpenTx(tx, rcpDate);
    const currency = (input.currency || treasury.currency || "YER").toUpperCase();
    const rate = await getExchangeRateToYER(tx, currency, rcpDate);
    const amountYER = dMul(amount, rate, 4);
    const voucherNumber = await nextSequenceCode(tx, "receiptVoucher", "RV", rcpDate);
    const controlAccounts = await getControlAccountsTx(tx);

    let projectId: string | null = input.projectId ?? null;
    let subProjectId: string | null = input.subProjectId ?? null;
    let harvestCycleId: string | null = null;
    let linkedInvCurrency = currency;
    let settledInvForeignAmt = amount;
    let bookedInvRate = rate;

    const activeTenantSlug = (input.tenantSlug || getActiveTenantSlug() || "default").trim().toLowerCase() || "default";
    const trimmedRef = input.referenceNumber ? input.referenceNumber.trim() : null;
    if (trimmedRef) {
      const [dupRcp, dupInst] = await Promise.all([
        tx.receiptVoucher.findFirst({
          where: {
            tenantSlug: activeTenantSlug,
            referenceNumber: trimmedRef,
            documentStatus: { notIn: ["VOIDED", "REJECTED"] },
          },
          select: { id: true, voucherNumber: true },
        }),
        tx.installmentVoucher.findUnique({
          where: { voucherNo: trimmedRef },
          select: { id: true, voucherNo: true },
        }),
      ]);
      if (dupRcp) {
        throw new Error(
          `DUPLICATE_COLLECTION_DOCUMENT: رقم مرجع التحصيل (${trimmedRef}) مستخدم مسبقاً في سند القبض ${dupRcp.voucherNumber}.`
        );
      }
      if (dupInst) {
        throw new Error(
          `DUPLICATE_COLLECTION_DOCUMENT: رقم مرجع التحصيل (${trimmedRef}) مستخدم مسبقاً في سند الدفعة ${dupInst.voucherNo}.`
        );
      }
    }

    const rawAllocList =
      input.allocations && input.allocations.length > 0
        ? input.allocations.filter((a) => a.invoiceId && Number(a.amount) > 0)
        : input.invoiceId
          ? [{ invoiceId: input.invoiceId, amount }]
          : [];

    // Aggregate duplicate invoiceIds so repeated allocations[] entries cannot exceed balanceDue
    const allocMap = new Map<string, number>();
    for (const a of rawAllocList) {
      allocMap.set(a.invoiceId, dAdd(allocMap.get(a.invoiceId) ?? 0, Number(a.amount), 4));
    }
    const allocList = Array.from(allocMap.entries()).map(([invoiceId, amt]) => ({ invoiceId, amount: round4(amt) }));

    const totalAllocated = allocList.reduce((s, a) => dAdd(s, Number(a.amount), 4), 0);
    const unappliedAmount = Math.max(0, round4(dSub(amount, totalAllocated, 4)));
    const validatedInvUpdates: Array<{ invoiceId: string; nextPaid: number; nextDue: number; nextStatus: string }> = [];
    const arSettlementLines: JournalLineInput[] = [];
    let netRealizedFxGain = 0;
    let netRealizedFxLoss = 0;

    if (allocList.length > 0) {
      if (totalAllocated > amount + 0.01) {
        throw new Error(
          `OVER_ALLOCATION: إجمالي التوزيع على الفواتير (${totalAllocated}) يتجاوز مبلغ سند القبض (${amount}).`
        );
      }

      const sortedInvIds = allocList.map((a) => a.invoiceId).sort();
      if (!isSqliteRuntime() && sortedInvIds.length > 0) {
        for (const iid of sortedInvIds) {
          await tx.$queryRawUnsafe(`SELECT id FROM "SalesInvoice" WHERE id = $1 FOR UPDATE`, iid);
        }
      }
      // Batch-fetch invoices & their AR line exchange rates to eliminate N+1 loop queries
      const invsBatch = await tx.salesInvoice.findMany({
        where: { id: { in: sortedInvIds } },
      });
      const invById = new Map(invsBatch.map((i) => [i.id, i]));
      const invJeIds = Array.from(
        new Set(invsBatch.map((i) => i.journalEntryId).filter((id): id is string => Boolean(id)))
      );
      const invArLines =
        invJeIds.length > 0
          ? await tx.journalEntryLine.findMany({
              where: { journalEntryId: { in: invJeIds }, accountId: customer.accountId },
              select: { journalEntryId: true, exchangeRate: true },
            })
          : [];
      const invArRateByJeId = new Map<string, number>();
      for (const ln of invArLines) {
        if (!invArRateByJeId.has(ln.journalEntryId) && toNum(ln.exchangeRate) > 0) {
          invArRateByJeId.set(ln.journalEntryId, toNum(ln.exchangeRate));
        }
      }
      let primaryProcessed = false;
      for (const alloc of allocList) {
        const inv = invById.get(alloc.invoiceId);
        if (!inv) throw new Error(`INVOICE_NOT_FOUND:${alloc.invoiceId}`);
        if (inv.customerId !== customer.id) throw new Error(`INVOICE_CUSTOMER_MISMATCH:${inv.invoiceNumber}`);
        if (inv.status === "VOIDED" || inv.documentStatus === "VOIDED" || inv.invoiceType === "CREDIT_NOTE") {
          throw new Error(`INVALID_ALLOCATION_TARGET:${inv.invoiceNumber}`);
        }
        if (toNum(inv.balanceDue) <= 0.005) {
          throw new Error(`INVOICE_ALREADY_PAID: الفاتورة (${inv.invoiceNumber}) محصلة بالكامل مسبقاً.`);
        }
        projectId = projectId || inv.projectId;
        subProjectId = subProjectId || inv.subProjectId;
        harvestCycleId = harvestCycleId || inv.harvestCycleId;
        const iCurr = (inv.currency || "YER").toUpperCase();
        const currentInvSpotRate = await getExchangeRateToYER(tx, iCurr, rcpDate);
        const allocBase = dMul(Number(alloc.amount), rate, 4);
        const amountInInvCurr = currency === iCurr ? Number(alloc.amount) : dDiv(allocBase, currentInvSpotRate, 4);

        if (amountInInvCurr > toNum(inv.balanceDue) + 0.01) {
          throw new Error(
            `ALLOCATION_EXCEEDS_BALANCE_DUE: المبلغ الموزع (${amountInInvCurr}) يتجاوز الرصيد المستحق على الفاتورة ${inv.invoiceNumber} (${toNum(inv.balanceDue)}).`
          );
        }

        let invBookedRate = toNum(inv.exchangeRate) > 0 && iCurr !== "YER" ? toNum(inv.exchangeRate) : currentInvSpotRate;
        if (inv.journalEntryId) {
          const batchedRate = invArRateByJeId.get(inv.journalEntryId);
          if (batchedRate && batchedRate > 0) {
            invBookedRate = batchedRate;
          }
        }
        if (!primaryProcessed) {
          linkedInvCurrency = iCurr;
          bookedInvRate = invBookedRate;
          settledInvForeignAmt = allocList.length === 1 ? amountInInvCurr : amount;
          primaryProcessed = true;
        }

        if (iCurr !== "YER" && amountInInvCurr > 0) {
          const effectiveAllocRate = dDiv(allocBase, amountInInvCurr, 6);
          if (Math.abs(effectiveAllocRate - invBookedRate) > 0.0001) {
            const fx = computeRealizedFxGainLoss({
              foreignAmount: amountInInvCurr,
              bookedRate: invBookedRate,
              settlementRate: effectiveAllocRate,
              side: "RECEIVABLE",
            });
            netRealizedFxGain = dAdd(netRealizedFxGain, fx.gainAmount, 4);
            netRealizedFxLoss = dAdd(netRealizedFxLoss, fx.lossAmount, 4);
            arSettlementLines.push({
              accountId: customer.accountId,
              credit: amountInInvCurr,
              baseCredit: fx.bookedBase,
              currency: iCurr,
              exchangeRate: invBookedRate,
              memo: `${input.notes || `تحصيل من العميل ${customer.nameAr}`} (${inv.invoiceNumber})`,
              projectId,
              subProjectId,
              harvestCycleId,
            });
          } else {
            arSettlementLines.push({
              accountId: customer.accountId,
              credit: amountInInvCurr,
              baseCredit: allocBase,
              currency: iCurr,
              exchangeRate: effectiveAllocRate,
              memo: `${input.notes || `تحصيل من العميل ${customer.nameAr}`} (${inv.invoiceNumber})`,
              projectId,
              subProjectId,
              harvestCycleId,
            });
          }
        } else {
          arSettlementLines.push({
            accountId: customer.accountId,
            credit: allocBase,
            baseCredit: allocBase,
            currency: "YER",
            exchangeRate: 1,
            memo: `${input.notes || `تحصيل من العميل ${customer.nameAr}`} (${inv.invoiceNumber})`,
            projectId,
            subProjectId,
            harvestCycleId,
          });
        }

        const nextPaid = dAdd(inv.paidAmount, amountInInvCurr, 4);
        const nextDue = Math.max(0, dSub(inv.totalAmount, nextPaid, 4));
        validatedInvUpdates.push({
          invoiceId: inv.id,
          nextPaid,
          nextDue,
          nextStatus: nextDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
        });
      }
    }

    let receiptUnappliedAccountCode: string | null = null;
    if (unappliedAmount > 0.005 || arSettlementLines.length === 0) {
      const unappForeign = arSettlementLines.length === 0 ? amount : unappliedAmount;
      const custDepositCode = controlAccounts.customerDepositsAccount || "213101";
      const custDepositAcc = await ensureStandardCoaAccountTx(tx, custDepositCode);
      receiptUnappliedAccountCode = custDepositAcc.code;
      arSettlementLines.push({
        accountId: custDepositAcc.id,
        credit: unappForeign,
        currency,
        exchangeRate: rate,
        memo: input.notes || `دفعة مقدمة من العميل تحت الحساب ${customer.nameAr}`,
        projectId,
        subProjectId,
        harvestCycleId,
      });
    }

    const treasuryRate = await getExchangeRateToYER(tx, treasury.currency, rcpDate);
    const amountInTreasuryCurr = dDiv(amountYER, treasuryRate, 4);

    void linkedInvCurrency;
    void settledInvForeignAmt;
    void bookedInvRate;

    const fxGainCode = controlAccounts.realizedFxGainAccount || "421101";
    const fxLossCode = controlAccounts.realizedFxLossAccount || "532101";

    const netFxDelta = round4(dSub(netRealizedFxGain, netRealizedFxLoss, 4));
    let fxLine: JournalLineInput | null = null;
    if (netFxDelta > 0.005) {
      const fxGainAcc = await ensureControlAccountTx(tx, fxGainCode, {
        nameAr: "أرباح فروق عملة محققة",
        nameEn: "Realized FX Gain",
        type: "REVENUE",
        parentCode: "421100",
      });
      fxLine = {
        accountId: fxGainAcc.id,
        credit: netFxDelta,
        currency: "YER",
        exchangeRate: 1,
        memo: `أرباح فروق عملة محققة لسند القبض ${voucherNumber}`,
        projectId,
        subProjectId,
        harvestCycleId,
      };
    } else if (netFxDelta < -0.005) {
      const fxLossAcc = await ensureControlAccountTx(tx, fxLossCode, {
        nameAr: "خسائر فروق عملة محققة",
        nameEn: "Realized FX Loss",
        type: "EXPENSE",
        parentCode: "532100",
      });
      fxLine = {
        accountId: fxLossAcc.id,
        debit: Math.abs(netFxDelta),
        currency: "YER",
        exchangeRate: 1,
        memo: `خسائر فروق عملة محققة لسند القبض ${voucherNumber}`,
        projectId,
        subProjectId,
        harvestCycleId,
      };
    }

    const costCenterId = input.costCenterId ?? customer.costCenterId ?? null;

    let je = await postJournalEntry({
      tx,
      date: rcpDate,
      costCenterId,
      reference: voucherNumber,
      narrationAr: `سند قبض ${voucherNumber} من العميل ${customer.nameAr} إلى ${treasury.nameAr}`,
      narrationEn: `Receipt Voucher ${voucherNumber} from ${customer.nameEn || customer.nameAr}`,
      sourceType: "CUSTOMER_RECEIPT",
      projectId,
      subProjectId,
      createdById: input.createdById,
      status: "POSTED",
      skipApprovalCheck: true,
      lines: [
        {
          accountId: treasury.accountId,
          debit: amount,
          currency,
          exchangeRate: rate,
          memo: `توريد إلى ${treasury.nameAr}`,
          projectId,
          subProjectId,
          harvestCycleId,
        },
        ...(fxLine ? [fxLine] : []),
        ...arSettlementLines,
      ],
    });

    const qrVerificationHash = computeQrVerificationCode(
      `INST:${voucherNumber}|PARTY:${customer.nameAr}|AMT:${amountYER}|DATE:${rcpDate.toISOString().slice(0, 10)}`
    );

    let receipt = await tx.receiptVoucher.create({
      data: {
        tenantSlug: activeTenantSlug,
        ...(input.linkedPaymentReceiptId ? { linkedPaymentReceiptId: input.linkedPaymentReceiptId } : {}),
        voucherNumber,
        referenceNumber: trimmedRef,
        date: rcpDate,
        customerId: customer.id,
        invoiceId: input.invoiceId ?? (allocList[0]?.invoiceId ?? null),
        allocationsJson: allocList.length > 0 ? JSON.stringify(allocList) : null,
        unappliedAmount,
        treasuryId: treasury.id,
        subProjectId,
        amount,
        currency,
        currencyCode: currency,
        exchangeRate: rate,
        foreignAmount: amount,
        baseAmount: amountYER,
        notes: input.notes || null,
        costCenterId,
        journalEntryId: je.id,
        qrVerificationHash,
        unappliedAccountCode: receiptUnappliedAccountCode,
      },
      include: { customer: true, invoice: true, treasury: true },
    });

    await tx.journalEntry.update({ where: { id: je.id }, data: { sourceId: receipt.id } });

    const approval = await evaluateAndRouteApprovalTx(tx, {
      module: "TREASURY",
      actionType: "CREATE_AND_POST",
      targetType: "ReceiptVoucher",
      targetId: receipt.id,
      documentNumber: voucherNumber,
      summaryAr: `اعتماد سند القبض ${voucherNumber} من ${customer.nameAr}`,
      summaryEn: `Receipt Voucher ${voucherNumber} from ${customer.nameEn || customer.nameAr}`,
      amountBase: amountYER,
      currencyCode: currency,
      afterSnapshot: { voucherNumber, amount, currency, amountYER },
      requestedById: input.createdById,
      skipApprovalCheck: input.skipApprovalCheck,
    });

    if (approval.requiresApproval) {
      je = await tx.journalEntry.update({
        where: { id: je.id },
        data: { status: "PENDING_APPROVAL", documentStatus: "PENDING_APPROVAL" },
        include: { lines: { include: { account: true } }, attachments: true },
      });
      receipt = { ...receipt, documentStatus: "PENDING_APPROVAL" };
    } else {
      for (const u of validatedInvUpdates) {
        await tx.salesInvoice.update({
          where: { id: u.invoiceId },
          data: {
            paidAmount: u.nextPaid,
            balanceDue: u.nextDue,
            status: u.nextStatus,
          },
        });
      }
      await tx.treasuryAccount.update({
        where: { id: treasury.id },
        data: {
          balance: dAdd(treasury.balance, amountInTreasuryCurr, 4),
          balanceYER: dAdd(treasury.balanceYER, amountYER, 4),
        },
      });
    }

    return { receipt, journalEntry: je, approvalRequest: approval.request };
  });
}

/**
 * Operational Bridge: Post Double-Entry Journal for OperatingExpense
 */
export async function postOperatingExpenseJournalTx(
  tx: Prisma.TransactionClient,
  input: {
    expenseId: string;
    projectId: string;
    subProjectId?: string | null;
    harvestCycleId?: string | null;
    category: string;
    subType: string;
    totalAmount: number;
    date: string;
    expenseAccountId?: string | null;
    expenseAccountCode?: string | null;
    customAccount?: CustomAccountInput | null;
    treasuryAccountId?: string | null;
    taxCodeId?: string | null;
    whtCodeId?: string | null;
    taxInclusive?: boolean;
    skipApprovalCheck?: boolean;
    overrideBudget?: boolean;
    createdById?: string;
  }
) {
  if (input.totalAmount <= 0) return null;
  const controlAccounts = await getControlAccountsTx(tx);
  const expDate = new Date(`${input.date}T10:00:00Z`);
  const taxBreak = await computeDocumentTaxTx(tx, {
    baseAmount: input.totalAmount,
    taxCodeId: input.taxCodeId,
    whtCodeId: input.whtCodeId,
    taxInclusive: input.taxInclusive,
    asOfDate: expDate,
  });

  const defaultExpCode = mapExpenseCategoryToCoaCode(input.category);
  const debitAccount = await resolveOrCreatePostingAccountTx(tx, {
    accountId: input.expenseAccountId,
    accountCode: input.expenseAccountCode,
    customAccount: input.customAccount,
    fallbackDefaultCode: defaultExpCode,
    userId: input.createdById,
  });

  const targetTreasury = input.treasuryAccountId
    ? await tx.treasuryAccount.findUnique({ where: { id: input.treasuryAccountId } })
    : (await tx.treasuryAccount.findUnique({ where: { id: "t1" } })) ||
    (await tx.treasuryAccount.findFirst({ where: { isDefaultPayments: true, isActive: true } }));

  const creditAccountId = targetTreasury?.accountId;
  const expProject = await tx.project.findUnique({ where: { id: input.projectId }, select: { costCenterId: true } });

  await checkBudgetAvailabilityTx(tx, {
    accountId: debitAccount.id,
    date: expDate,
    proposedBaseAmount: taxBreak.netAmount,
    costCenterId: expProject?.costCenterId ?? null,
    projectId: input.projectId,
    overrideBudget: input.overrideBudget,
    actorUserId: input.createdById,
  });

  const expLines: JournalLineInput[] = [
    {
      accountId: debitAccount.id,
      debit: taxBreak.netAmount,
      projectId: input.projectId,
      subProjectId: input.subProjectId ?? null,
      harvestCycleId: input.harvestCycleId ?? null,
      memo: input.subType,
    },
    ...(taxBreak.taxAmount > 0.005
      ? [
        {
          accountCode: taxBreak.purchaseTaxAccountCode || controlAccounts.taxReceivableAccount || "114301",
          debit: taxBreak.taxAmount,
          projectId: input.projectId,
          subProjectId: input.subProjectId ?? null,
          harvestCycleId: input.harvestCycleId ?? null,
          memo: `ضريبة مدخلات مصروف - ${input.subType}`,
        },
      ]
      : []),
    ...(taxBreak.whtAmount > 0.005
      ? [
        {
          accountCode: taxBreak.whtAccountCode || controlAccounts.whtPayableAccount || "214201",
          credit: taxBreak.whtAmount,
          projectId: input.projectId,
          subProjectId: input.subProjectId ?? null,
          harvestCycleId: input.harvestCycleId ?? null,
          memo: `ضريبة استقطاع مصروف - ${input.subType}`,
        },
      ]
      : []),
    {
      ...(creditAccountId
        ? { accountId: creditAccountId }
        : { accountCode: controlAccounts.cashAccount || "111101" }),
      credit: taxBreak.payableAfterWht,
      projectId: input.projectId,
      subProjectId: input.subProjectId ?? null,
      harvestCycleId: input.harvestCycleId ?? null,
      memo: `صرف نقدي - ${input.subType}`,
    },
  ];

  let je = await postJournalEntry({
    tx,
    costCenterId: expProject?.costCenterId ?? null,
    date: expDate,
    reference: `EXP-${input.expenseId.slice(-6).toUpperCase()}`,
    narrationAr: `مصروف تشغيلي (${input.category}): ${input.subType}`,
    narrationEn: `Operating Expense (${input.category})`,
    sourceType: "EXPENSE",
    sourceId: input.expenseId,
    projectId: input.projectId,
    subProjectId: input.subProjectId ?? null,
    createdById: input.createdById,
    skipApprovalCheck: true,
    lines: expLines,
  });

  if (taxBreak.taxAmount > 0 || taxBreak.whtAmount > 0 || input.taxCodeId) {
    await tx.operatingExpense.updateMany({
      where: { id: input.expenseId },
      data: {
        taxCodeId: input.taxCodeId ?? null,
        netAmount: taxBreak.netAmount,
        taxAmount: taxBreak.taxAmount,
        whtAmount: taxBreak.whtAmount,
        totalAmount: taxBreak.grossAmount,
      },
    });
  }

  const approval = await evaluateAndRouteApprovalTx(tx, {
    module: "EXPENSES",
    actionType: "CREATE_AND_POST",
    targetType: "OperatingExpense",
    targetId: input.expenseId,
    documentNumber: `EXP-${input.expenseId.slice(-6).toUpperCase()}`,
    summaryAr: `اعتماد مصروف تشغيلي (${input.category}): ${input.subType}`,
    summaryEn: `Operating Expense (${input.category}): ${input.subType}`,
    amountBase: taxBreak.grossAmount,
    currencyCode: "YER",
    afterSnapshot: { category: input.category, subType: input.subType, totalAmount: taxBreak.grossAmount },
    requestedById: input.createdById,
    skipApprovalCheck: input.skipApprovalCheck,
  });

  if (approval.requiresApproval) {
    je = await tx.journalEntry.update({
      where: { id: je.id },
      data: { status: "PENDING_APPROVAL", documentStatus: "PENDING_APPROVAL" },
      include: { lines: { include: { account: true } }, attachments: true },
    });
  } else if (targetTreasury) {
    const trRate = await getExchangeRateToYER(tx, targetTreasury.currency, expDate);
    const amountInTrCurr = dDiv(taxBreak.payableAfterWht, trRate, 4);
    await tx.treasuryAccount.update({
      where: { id: targetTreasury.id },
      data: {
        balance: dSub(targetTreasury.balance, amountInTrCurr, 4),
        balanceYER: dSub(targetTreasury.balanceYER, taxBreak.payableAfterWht, 4),
      },
    });
  }

  return je;
}

/**
 * Operational Bridge: Post Double-Entry Journal for WorkerWageEntry (Accrual + Optional Initial Payout)
 */
export async function postWorkerWageJournalTx(
  tx: Prisma.TransactionClient,
  input: {
    wageEntryId: string;
    workerName: string;
    workerAccountId: string;
    projectId: string;
    subProjectId?: string | null;
    harvestCycleId?: string | null;
    totalWage: number;
    creditAmount: number;
    date: string;
    createdById?: string;
    expenseAccountId?: string | null;
    expenseAccountCode?: string | null;
    customAccount?: CustomAccountInput | null;
    treasuryAccountId?: string | null;
    costCenterId?: string | null;
    skipApprovalCheck?: boolean;
  }
) {
  if (input.totalWage <= 0) return null;

  const controlAccounts = await getControlAccountsTx(tx);
  const expenseAccount = await resolveOrCreatePostingAccountTx(tx, {
    accountId: input.expenseAccountId,
    accountCode: input.expenseAccountCode,
    customAccount: input.customAccount,
    fallbackDefaultCode: controlAccounts.directLaborAccount || controlAccounts.cogsAccount || "511101",
    userId: input.createdById,
  });

  const wageProject = await tx.project.findUnique({ where: { id: input.projectId }, select: { costCenterId: true } });
  const wageWorkerAcc = await tx.account.findUnique({ where: { id: input.workerAccountId }, select: { defaultCostCenterId: true } });
  const wageCostCenterId = input.costCenterId ?? wageProject?.costCenterId ?? wageWorkerAcc?.defaultCostCenterId ?? null;

  let accrual = await postJournalEntry({
    tx,
    costCenterId: wageCostCenterId,
    date: new Date(`${input.date}T10:00:00Z`),
    reference: `WRK-ACC-${input.wageEntryId.slice(-6).toUpperCase()}`,
    narrationAr: `استحقاق أجر العامل ${input.workerName}`,
    narrationEn: `Worker Wage Accrual: ${input.workerName}`,
    sourceType: "WORKER_ACCRUAL",
    sourceId: input.wageEntryId,
    projectId: input.projectId,
    subProjectId: input.subProjectId ?? null,
    createdById: input.createdById,
    skipApprovalCheck: true,
    lines: [
      {
        accountId: expenseAccount.id,
        accountCode: expenseAccount.code,
        debit: input.totalWage,
        projectId: input.projectId,
        subProjectId: input.subProjectId ?? null,
        harvestCycleId: input.harvestCycleId ?? null,
        memo: `أجور عمالة مباشرة - ${input.workerName}`,
      },
      {
        accountId: input.workerAccountId,
        credit: input.totalWage,
        projectId: input.projectId,
        subProjectId: input.subProjectId ?? null,
        harvestCycleId: input.harvestCycleId ?? null,
        memo: `مستحق للعامل ${input.workerName}`,
      },
    ],
  });

  let payoutTreasuryForUpdate: Awaited<ReturnType<typeof tx.treasuryAccount.findUnique>> = null;
  if (input.creditAmount > 0) {
    payoutTreasuryForUpdate = input.treasuryAccountId
      ? await tx.treasuryAccount.findUnique({ where: { id: input.treasuryAccountId } })
      : (await tx.treasuryAccount.findUnique({ where: { id: "t1" } })) ||
      (await tx.treasuryAccount.findFirst({ where: { isDefaultPayments: true, isActive: true } }));

    await postJournalEntry({
      tx,
      costCenterId: wageCostCenterId,
      date: new Date(`${input.date}T10:05:00Z`),
      reference: `WRK-PAY-${input.wageEntryId.slice(-6).toUpperCase()}`,
      narrationAr: `صرف دفعة للعامل ${input.workerName}`,
      narrationEn: `Worker Wage Payout: ${input.workerName}`,
      sourceType: "WORKER_PAYOUT",
      sourceId: input.wageEntryId,
      projectId: input.projectId,
      subProjectId: input.subProjectId ?? null,
      createdById: input.createdById,
      skipApprovalCheck: true,
      lines: [
        {
          accountId: input.workerAccountId,
          debit: input.creditAmount,
          projectId: input.projectId,
          subProjectId: input.subProjectId ?? null,
          harvestCycleId: input.harvestCycleId ?? null,
          memo: `تسوية مستحقات ${input.workerName}`,
        },
        {
          ...(payoutTreasuryForUpdate?.accountId
            ? { accountId: payoutTreasuryForUpdate.accountId }
            : { accountCode: controlAccounts.cashAccount || "111101" }),
          credit: input.creditAmount,
          projectId: input.projectId,
          subProjectId: input.subProjectId ?? null,
          harvestCycleId: input.harvestCycleId ?? null,
          memo: `صرف نقدي للعامل ${input.workerName}`,
        },
      ],
    });
  }

  const approval = await evaluateAndRouteApprovalTx(tx, {
    module: "WORKERS",
    actionType: "CREATE_AND_POST",
    targetType: "WorkerWageEntry",
    targetId: input.wageEntryId,
    documentNumber: `WRK-${input.wageEntryId.slice(-6).toUpperCase()}`,
    summaryAr: `اعتماد أجر العامل ${input.workerName}`,
    summaryEn: `Worker Wage: ${input.workerName}`,
    amountBase: input.totalWage,
    currencyCode: "YER",
    afterSnapshot: { workerName: input.workerName, totalWage: input.totalWage, creditAmount: input.creditAmount },
    requestedById: input.createdById,
    skipApprovalCheck: input.skipApprovalCheck,
  });

  if (approval.requiresApproval) {
    await tx.journalEntry.updateMany({
      where: { sourceId: input.wageEntryId, status: "POSTED" },
      data: { status: "PENDING_APPROVAL", documentStatus: "PENDING_APPROVAL" },
    });
    accrual = await tx.journalEntry.findUniqueOrThrow({
      where: { id: accrual.id },
      include: { lines: { include: { account: true } }, attachments: true },
    });
  } else if (payoutTreasuryForUpdate && input.creditAmount > 0) {
    const trRate = await getExchangeRateToYER(tx, payoutTreasuryForUpdate.currency, input.date);
    const amountInTrCurr = dDiv(input.creditAmount, trRate, 4);
    await tx.treasuryAccount.update({
      where: { id: payoutTreasuryForUpdate.id },
      data: {
        balance: dSub(payoutTreasuryForUpdate.balance, amountInTrCurr, 4),
        balanceYER: dSub(payoutTreasuryForUpdate.balanceYER, input.creditAmount, 4),
      },
    });
  }

  return accrual;
}

export interface CoaTreeNode {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  level: number;
  type: string;
  isPosting: boolean;
  generation: number;
  isPostable: boolean;
  subLedgerType: string | null;
  defaultCostCenterId: string | null;
  parentId: string | null;
  directDebit: number;
  directCredit: number;
  rolledUpDebit: number;
  rolledUpCredit: number;
  rolledUpBalance: number;
  // Aliases for full backwards compatibility
  rollupDebit: number;
  rollupCredit: number;
  balance: number; // Natural balance: DR - CR for ASSET/EXPENSE; CR - DR for LIABILITY/EQUITY/REVENUE
  childrenCount: number;
  lineageChain: {
    id: string;
    code: string;
    nameAr: string;
    nameEn: string;
    level: number;
  }[];
  children: CoaTreeNode[];
}

/**
 * Standard 6-Generation Hierarchical Chart of Accounts Engine
 * Computes directDebit, directCredit, rolledUpDebit, rolledUpCredit, rolledUpBalance,
 * childrenCount, and lineageChain (ordered array of ancestor accounts from Gen 1 to current node).
 */
export function buildHierarchicalCoaTree(
  accounts: Array<{
    id: string;
    code: string;
    nameAr: string;
    nameEn: string;
    level: number;
    type: string;
    isPosting: boolean;
    parentId: string | null;
    parentCode?: string | null;
    subLedgerType?: string | null;
    defaultCostCenterId?: string | null;
  }>,
  journalLines: Array<{
    accountId: string;
    debitBase?: number | Prisma.Decimal | null;
    creditBase?: number | Prisma.Decimal | null;
    debit?: number | Prisma.Decimal | null;
    credit?: number | Prisma.Decimal | null;
  }>
): {
  tree: CoaTreeNode[];
  flat: Omit<CoaTreeNode, "children">[];
  nodeMap: Map<string, CoaTreeNode>;
} {
  const totalsByAccount = new Map<string, { dr: number; cr: number }>();
  for (const line of journalLines) {
    const dr = toNum(line.debitBase ?? line.debit ?? 0);
    const cr = toNum(line.creditBase ?? line.credit ?? 0);
    const curr = totalsByAccount.get(line.accountId) || { dr: 0, cr: 0 };
    curr.dr += dr;
    curr.cr += cr;
    totalsByAccount.set(line.accountId, curr);
  }

  const nodeMap = new Map<string, CoaTreeNode>();
  const byCode = new Map<string, CoaTreeNode>();
  const parentCodeById = new Map<string, string | null>();
  for (const acc of accounts) {
    const direct = totalsByAccount.get(acc.id) || { dr: 0, cr: 0 };
    const treeNode: CoaTreeNode = {
      id: acc.id,
      code: acc.code,
      nameAr: acc.nameAr,
      nameEn: acc.nameEn,
      level: acc.level,
      type: acc.type,
      isPosting: acc.isPosting,
      generation: acc.level,
      isPostable: acc.isPosting,
      subLedgerType: acc.subLedgerType ?? null,
      defaultCostCenterId: acc.defaultCostCenterId ?? null,
      parentId: acc.parentId,
      directDebit: round4(direct.dr),
      directCredit: round4(direct.cr),
      rolledUpDebit: round4(direct.dr),
      rolledUpCredit: round4(direct.cr),
      rolledUpBalance: 0,
      rollupDebit: round4(direct.dr),
      rollupCredit: round4(direct.cr),
      balance: 0,
      childrenCount: 0,
      lineageChain: [],
      children: [],
    };
    nodeMap.set(acc.id, treeNode);
    byCode.set(acc.code, treeNode);
    parentCodeById.set(acc.id, acc.parentCode ?? null);
  }

  const roots: CoaTreeNode[] = [];
  for (const node of nodeMap.values()) {
    let resolvedParent = node.parentId ? nodeMap.get(node.parentId) : undefined;
    if (!resolvedParent) {
      const pCode = parentCodeById.get(node.id);
      if (pCode) {
        const candidate = byCode.get(pCode);
        if (candidate && candidate.id !== node.id) {
          resolvedParent = candidate;
          node.parentId = candidate.id;
        }
      }
    }
    if (resolvedParent && resolvedParent.id !== node.id) {
      resolvedParent.children.push(node);
    } else {
      roots.push(node);
    }
  }

  // Compute lineageChain from Gen 1 down to the node itself
  for (const node of nodeMap.values()) {
    const chain: { id: string; code: string; nameAr: string; nameEn: string; level: number }[] = [];
    let curr: CoaTreeNode | undefined = node;
    const visited = new Set<string>();
    while (curr && !visited.has(curr.id)) {
      visited.add(curr.id);
      chain.unshift({
        id: curr.id,
        code: curr.code,
        nameAr: curr.nameAr,
        nameEn: curr.nameEn,
        level: curr.level,
      });
      curr = curr.parentId ? nodeMap.get(curr.parentId) : undefined;
    }
    node.lineageChain = chain;
  }

  // Recursive post-order rollup calculation
  function computeRollup(node: CoaTreeNode): { dr: number; cr: number } {
    let dr = node.directDebit;
    let cr = node.directCredit;
    for (const child of node.children) {
      const childSum = computeRollup(child);
      dr = round4(dr + childSum.dr);
      cr = round4(cr + childSum.cr);
    }
    node.rolledUpDebit = dr;
    node.rolledUpCredit = cr;
    node.rollupDebit = dr;
    node.rollupCredit = cr;
    node.childrenCount = node.children.length;
    const isDebitNormal = node.type === "ASSET" || node.type === "EXPENSE";
    const bal = round4(isDebitNormal ? dr - cr : cr - dr);
    node.rolledUpBalance = bal;
    node.balance = bal;
    return { dr, cr };
  }

  for (const root of roots) {
    computeRollup(root);
  }

  const flat = Array.from(nodeMap.values()).map((n) => {
    const { children: _children, ...rest } = n;
    void _children;
    return rest;
  });

  return { tree: roots, flat, nodeMap };
}

export async function suggestNextHierarchicalCodeTx(
  tx: Prisma.TransactionClient,
  parent: Account | null,
  level: number,
  type?: string
): Promise<string> {
  void type;
  if (!parent) {
    const roots = await tx.account.findMany({
      where: { level: 1 },
      select: { code: true },
      orderBy: { code: "desc" },
    });
    let highestNum = 0;
    for (const r of roots) {
      const n = parseInt(r.code, 10);
      if (Number.isFinite(n) && n > highestNum) highestNum = n;
    }
    return highestNum > 0 ? String(highestNum + 100000) : "100000";
  }

  const siblings = await tx.account.findMany({
    where: { parentId: parent.id },
    select: { code: true },
    orderBy: { code: "desc" },
  });

  if (level === 6) {
    // Gen 6 sub-leaves: parent.code + 2 digits (e.g., 11110101)
    if (siblings.length === 0) {
      return `${parent.code}01`;
    }
    let maxSuffix = 0;
    for (const s of siblings) {
      if (s.code.startsWith(parent.code)) {
        const suffixStr = s.code.slice(parent.code.length);
        const suffixNum = parseInt(suffixStr, 10);
        if (Number.isFinite(suffixNum) && suffixNum > maxSuffix) {
          maxSuffix = suffixNum;
        }
      }
    }
    const nextSuffix = String(maxSuffix + 1).padStart(2, "0");
    return `${parent.code}${nextSuffix}`;
  }

  if (level === 5) {
    // Gen 5 analytical accounts
    if (siblings.length === 0) {
      if (parent.code.endsWith("00") && parent.code.length === 6) {
        return `${parent.code.slice(0, 4)}01`;
      }
      return `${parent.code}01`;
    }
    let maxVal = 0;
    for (const s of siblings) {
      const val = parseInt(s.code, 10);
      if (Number.isFinite(val) && val > maxVal) {
        maxVal = val;
      }
    }
    return String(maxVal + 1);
  }

  const step = level === 2 ? 10000 : level === 3 ? 1000 : 100;
  if (siblings.length === 0) {
    const pNum = parseInt(parent.code, 10);
    if (Number.isFinite(pNum)) {
      return String(pNum + step);
    }
    return `${parent.code}01`;
  }

  let maxVal = 0;
  for (const s of siblings) {
    const val = parseInt(s.code, 10);
    if (Number.isFinite(val) && val > maxVal) {
      maxVal = val;
    }
  }
  return String(maxVal + step);
}

export interface CreateHierarchicalAccountInput {
  code?: string;
  nameAr: string;
  nameEn?: string;
  type?: AccountType | string;
  level?: 1 | 2 | 3 | 4 | 5 | 6 | number;
  parentId?: string | null;
  parentCode?: string | null;
  isPosting?: boolean;
  tx?: Prisma.TransactionClient;
  userId?: string | null;
}

/**
 * Creates an account across any generation (Gen 1 to Gen 6) following IFRS COA integrity rules:
 * - isPosting = false for summary headers (Gen 1-4, or Gen 5 with Gen 6 children)
 * - isPosting = true for operational posting leaves (Gen 5 leaves or Gen 6 leaves)
 * - Auto-promotes zero-transaction Gen 5 leaves to summary headers if a Gen 6 child is added
 * - Rejects adding children if the parent already holds posted journal lines
 */
export async function createHierarchicalAccount(
  input: CreateHierarchicalAccountInput
): Promise<Account> {
  const run = async (tx: Prisma.TransactionClient): Promise<Account> => {
    const nameAr = input.nameAr?.trim();
    if (!nameAr) {
      throw new Error("ACCOUNT_NAME_REQUIRED: يرجى إدخال اسم الحساب بالعربية");
    }
    const nameEn = input.nameEn?.trim() || nameAr;

    // Resolve parent if provided
    let parent: Account | null = null;
    if (input.parentId) {
      parent = await tx.account.findUnique({ where: { id: input.parentId } });
      if (!parent) {
        throw new Error(`PARENT_ACCOUNT_NOT_FOUND: الحساب الأب المعرف برقم ${input.parentId} غير موجود`);
      }
    } else if (input.parentCode) {
      parent = await tx.account.findUnique({ where: { code: input.parentCode } });
      if (!parent) {
        throw new Error(`PARENT_ACCOUNT_NOT_FOUND: الحساب الأب بالرمز ${input.parentCode} غير موجود`);
      }
    }

    let level: number;
    let type: string;
    let isPosting: boolean;

    if (parent) {
      if (parent.level >= 6) {
        throw new Error(
          "CANNOT_EXCEED_LEVEL_6: لا يمكن إنشاء حساب فرعي دون المستوى السادس (الجيل السادس هو أدنى مستوى تشغيلي في النظام)"
        );
      }
      level = parent.level + 1;
      if (input.level && input.level !== level) {
        throw new Error(
          `INVALID_LEVEL_DEPTH: مستوى الحساب (${input.level}) غير مطابق للعمق الهيكلي للحساب الأب (${parent.level}). يجب أن يكون المستوى ${level}`
        );
      }
      type = (input.type as string) || parent.type;

      // IFRS COA integrity check:
      // If parent was a posting leaf, check if it has existing journal entries
      if (parent.isPosting) {
        const txCount = await tx.journalEntryLine.count({
          where: { accountId: parent.id },
        });
        if (txCount > 0) {
          throw new Error(
            `PARENT_HAS_TRANSACTIONS: لا يمكن تفريع الحساب '${parent.code} - ${parent.nameAr}' (المستوى ${parent.level}) لوجود ${txCount} قيد/حركات يومية مسجلة عليه مباشرة. يرجى نقل أو إعادة تبويب القيود إلى حساب فرعي قبل التفريع لضمان سلامة القيود المزدوجة.`
          );
        }
        // Auto-promote parent from posting leaf to summary header
        await tx.account.update({
          where: { id: parent.id },
          data: { isPosting: false, isPostable: false },
        });
      }

      // Determine posting eligibility:
      // Gen 1-4 are headers (false)
      // Gen 5 is leaf by default (true), unless caller specifies isPosting = false
      // Gen 6 is always posting leaf (true)
      if (level <= 4) {
        isPosting = false;
      } else if (level === 5) {
        isPosting = input.isPosting !== undefined ? input.isPosting : true;
      } else {
        // level === 6
        isPosting = true;
      }
    } else {
      // Root Generation 1 (Main Class)
      level = 1;
      if (input.level && input.level !== 1) {
        throw new Error("ROOT_MUST_BE_LEVEL_1: الحساب الرئيسي الذي ليس له أب يجب أن يكون من الجيل الأول (Level 1)");
      }
      if (!input.type) {
        throw new Error(
          "ACCOUNT_TYPE_REQUIRED: يجب تحديد نوع الحساب (ASSET, LIABILITY, EQUITY, REVENUE, EXPENSE) للحساب الرئيسي"
        );
      }
      type = input.type;
      isPosting = false; // Gen 1 is never a posting leaf
    }

    // Determine code
    let finalCode = input.code?.trim();
    if (!finalCode) {
      finalCode = await suggestNextHierarchicalCodeTx(tx, parent, level, type);
    }

    const duplicate = await tx.account.findUnique({ where: { code: finalCode } });
    if (duplicate) {
      throw new Error(`DUPLICATE_ACCOUNT_CODE: رمز الحساب '${finalCode}' مستخدم مسبقاً (${duplicate.nameAr})`);
    }

    const created = await tx.account.create({
      data: {
        code: finalCode,
        nameAr,
        nameEn,
        level,
        type,
        isPosting,
        parentCode: parent ? parent.code : input.parentCode ?? null,
        parentId: parent ? parent.id : null,
        ...deriveGenFields(level, isPosting, parent ? parent.id : null),
      },
    });

    if (input.userId) {
      await recordAuditDiffTx(tx, {
        userId: input.userId,
        action: "CREATE",
        entity: "Account",
        entityId: created.id,
        before: null,
        after: {
          code: created.code,
          nameAr: created.nameAr,
          level: created.level,
          type: created.type,
          isPosting: created.isPosting,
          parentId: created.parentId,
        },
      });
    }

    return created;
  };

  if (input.tx) {
    return run(input.tx);
  }
  return prisma.$transaction(run);
}

export async function resolveLatestRolloverAnchorDate(
  client: DbClient,
  asOfEnd?: Date
): Promise<Date | undefined> {
  const fyRollovers = await client.fiscalYear.findMany({
    where: { openingJournalEntryId: { not: null } },
    select: { openingJournalEntryId: true },
  });
  const rolloverIds = fyRollovers
    .map((f) => f.openingJournalEntryId)
    .filter((id): id is string => Boolean(id));

  const latestOpeningEntry = await client.journalEntry.findFirst({
    where: {
      status: "POSTED",
      documentStatus: "POSTED",
      entryType: "OPENING",
      ...(asOfEnd ? { date: { lte: asOfEnd } } : {}),
      OR: [
        ...(rolloverIds.length > 0 ? [{ id: { in: rolloverIds } }] : []),
        { sourceType: "YEAR_END_ROLLOVER" },
        { entryNumber: { startsWith: "OPN-" } },
        { reference: { startsWith: "OPEN-FY" } },
      ],
    },
    orderBy: { date: "desc" },
    select: { date: true },
  });

  return latestOpeningEntry?.date ?? undefined;
}

export async function getCoaTreeWithBalances(
  filters: FinancialReportFilters = {},
  clientArg?: DbClient
): Promise<{
  tree: CoaTreeNode[];
  flat: Omit<CoaTreeNode, "children">[];
}> {
  const db = filters.client ?? clientArg ?? prisma;
  const accounts = await db.account.findMany({
    orderBy: { code: "asc" },
  });

  let effectiveFilters = filters;
  if (!filters.fromDate && !filters.includeYearEndClosing) {
    let asOfEnd: Date | undefined;
    if (filters.toDate) {
      asOfEnd = new Date(filters.toDate);
      if (typeof filters.toDate === "string" && filters.toDate.length <= 10) {
        asOfEnd.setUTCHours(23, 59, 59, 999);
      }
    }
    const anchorDate = await resolveLatestRolloverAnchorDate(db, asOfEnd);
    if (anchorDate) {
      effectiveFilters = { ...filters, fromDate: anchorDate };
    }
  }

  const lineWhere = buildPostedLineWhere(effectiveFilters);
  const grouped = await db.journalEntryLine.groupBy({
    by: ["accountId"],
    where: lineWhere,
    _sum: { debitBase: true, creditBase: true },
  });

  const lines = grouped.map((g) => ({
    accountId: g.accountId,
    debitBase: g._sum.debitBase,
    creditBase: g._sum.creditBase,
  }));

  const { tree, flat } = buildHierarchicalCoaTree(accounts, lines);
  return { tree, flat };
}

function buildPostedLineWhere(filters: FinancialReportFilters): Prisma.JournalEntryLineWhereInput {
  const dateFilter: Prisma.DateTimeFilter = {};
  if (filters.fromDate) dateFilter.gte = new Date(filters.fromDate);
  if (filters.toDate) {
    const end = new Date(filters.toDate);
    if (typeof filters.toDate === "string" && filters.toDate.length <= 10) {
      end.setUTCHours(23, 59, 59, 999);
    }
    dateFilter.lte = end;
  }

  return {
    ...(filters.projectId && filters.projectId !== "ALL" ? { projectId: filters.projectId } : {}),
    ...(filters.subProjectId && filters.subProjectId !== "ALL" ? { subProjectId: filters.subProjectId } : {}),
    ...(filters.costCenterId && filters.costCenterId !== "ALL" ? { costCenterId: filters.costCenterId } : {}),
    journalEntry: {
      status: "POSTED",
      documentStatus: "POSTED",
      ...(!filters.includeYearEndClosing ? { entryType: { not: "YEAR_END_CLOSING" } } : {}),
      ...(filters.fromDate || filters.toDate ? { date: dateFilter } : {}),
    },
  };
}

/**
 * 5. Dynamic Financial Reports purely from POSTED JournalEntryLine records:
 *    - Trial Balance (Levels 1-5)
 *    - Profit & Loss (Consolidated + Per Project)
 *    - Balance Sheet (Assets = Liabilities + Equity + Net Result)
 *    - Budget vs. Actual Variance
 */
export async function generateFinancialReports(
  filters: FinancialReportFilters = {},
  clientArg?: DbClient
) {
  const db = filters.client ?? clientArg ?? prisma;
  const scopedFilters: FinancialReportFilters = { ...filters, client: db };
  const { flat } = await getCoaTreeWithBalances(scopedFilters, db);
  const maxLevel = filters.maxLevel && filters.maxLevel >= 1 && filters.maxLevel <= 6 ? filters.maxLevel : 6;

  // Optional Opening + Movement + Ending columns when explicit fromDate is supplied
  let openingById: Map<string, { rollupDebit: number; rollupCredit: number; balance: number; directDebit: number; directCredit: number }> | null = null;
  let endingById: Map<string, { rollupDebit: number; rollupCredit: number; balance: number; directDebit: number; directCredit: number }> | null = null;
  let totalOpeningDebits = 0;
  let totalOpeningCredits = 0;
  let totalEndingDebits = 0;
  let totalEndingCredits = 0;

  if (filters.fromDate) {
    const startDt = new Date(filters.fromDate);
    const openingEnd = new Date(startDt.getTime() - 1);
    const openingAnchor = await resolveLatestRolloverAnchorDate(db, openingEnd);
    const [openRes, endRes] = await Promise.all([
      getCoaTreeWithBalances(
        {
          ...scopedFilters,
          fromDate: openingAnchor,
          toDate: openingEnd,
          includeYearEndClosing: !openingAnchor,
        },
        db
      ),
      getCoaTreeWithBalances(
        {
          ...scopedFilters,
          fromDate: undefined,
          includeYearEndClosing: Boolean(filters.includeYearEndClosing),
        },
        db
      ),
    ]);
    openingById = new Map(openRes.flat.map((n) => [n.id, n]));
    endingById = new Map(endRes.flat.map((n) => [n.id, n]));
    const openPosting = openRes.flat.filter((n) => n.isPosting);
    totalOpeningDebits = round4(
      openPosting.reduce((s, r) => {
        const net = round4(dSub(r.rollupDebit, r.rollupCredit));
        return dAdd(s, net > 0 ? net : 0);
      }, 0)
    );
    totalOpeningCredits = round4(
      openPosting.reduce((s, r) => {
        const net = round4(dSub(r.rollupDebit, r.rollupCredit));
        return dAdd(s, net < 0 ? Math.abs(net) : 0);
      }, 0)
    );
    const endPosting = endRes.flat.filter((n) => n.isPosting);
    totalEndingDebits = round4(
      endPosting.reduce((s, r) => {
        const net = round4(dSub(r.rollupDebit, r.rollupCredit));
        return dAdd(s, net > 0 ? net : 0);
      }, 0)
    );
    totalEndingCredits = round4(
      endPosting.reduce((s, r) => {
        const net = round4(dSub(r.rollupDebit, r.rollupCredit));
        return dAdd(s, net < 0 ? Math.abs(net) : 0);
      }, 0)
    );
  }

  // Trial Balance
  const trialBalanceRows = flat
    .filter((n) => {
      const openNode = openingById?.get(n.id);
      const endNode = endingById?.get(n.id);
      return (
        n.level <= maxLevel &&
        (n.rollupDebit > 0 ||
          n.rollupCredit > 0 ||
          (openNode && (openNode.rollupDebit > 0 || openNode.rollupCredit > 0)) ||
          (endNode && (endNode.rollupDebit > 0 || endNode.rollupCredit > 0)) ||
          n.level <= 2)
      );
    })
    .map((n) => {
      const net = round4(dSub(n.rollupDebit, n.rollupCredit));
      const openNode = openingById?.get(n.id);
      const openNet = openNode ? round4(dSub(openNode.rollupDebit, openNode.rollupCredit)) : 0;
      const endNode = endingById?.get(n.id);
      const endNet = endNode ? round4(dSub(endNode.rollupDebit, endNode.rollupCredit)) : net;
      return {
        id: n.id,
        code: n.code,
        nameAr: n.nameAr,
        nameEn: n.nameEn,
        level: n.level,
        type: n.type,
        isPosting: n.isPosting,
        openingDebit: openNet > 0 ? openNet : 0,
        openingCredit: openNet < 0 ? Math.abs(openNet) : 0,
        periodDebit: n.rollupDebit,
        periodCredit: n.rollupCredit,
        endingDebit: endNet > 0 ? endNet : 0,
        endingCredit: endNet < 0 ? Math.abs(endNet) : 0,
        totalDebit: n.rollupDebit,
        totalCredit: n.rollupCredit,
        netDebit: net > 0 ? net : 0,
        netCredit: net < 0 ? Math.abs(net) : 0,
        balance: n.balance,
      };
    });

  // Sum strictly across Tier-5/6 posting accounts to verify total debits === total credits without double counting parents
  const postingRows = flat.filter((n) => n.isPosting);
  const totalLedgerDebits = round4(postingRows.reduce((s, r) => dAdd(s, r.directDebit), 0));
  const totalLedgerCredits = round4(postingRows.reduce((s, r) => dAdd(s, r.directCredit), 0));
  const isTrialBalanced = Math.abs(dSub(totalLedgerDebits, totalLedgerCredits)) <= 0.005;

  // Profit & Loss (Income Statement) - capture ALL active REVENUE and EXPENSE accounts (never omit 54+/6*/custom)
  // Always exclude YEAR_END_CLOSING from P&L even when caller requested includeYearEndClosing for Trial Balance.
  const pnlPostingRows = filters.includeYearEndClosing
    ? (
      await getCoaTreeWithBalances(
        {
          ...scopedFilters,
          includeYearEndClosing: false,
        },
        db
      )
    ).flat.filter((n) => n.isPosting)
    : postingRows;
  const revenueAccounts = pnlPostingRows.filter((n) => n.type === "REVENUE" && (n.directDebit > 0 || n.directCredit > 0));
  const operatingRevenueAccounts = revenueAccounts.filter((n) => !n.code.startsWith("42"));
  const otherIncomeAccounts = revenueAccounts.filter((n) => n.code.startsWith("42"));
  const cogsAccounts = pnlPostingRows.filter(
    (n) => n.type === "EXPENSE" && n.code.startsWith("51") && (n.directDebit > 0 || n.directCredit > 0)
  );
  const opexAccounts = pnlPostingRows.filter(
    (n) => n.type === "EXPENSE" && n.code.startsWith("52") && (n.directDebit > 0 || n.directCredit > 0)
  );
  const otherExpenseAccounts = pnlPostingRows.filter(
    (n) => n.type === "EXPENSE" && !n.code.startsWith("51") && !n.code.startsWith("52") && (n.directDebit > 0 || n.directCredit > 0)
  );
  const adminAccounts = otherExpenseAccounts.filter((n) => n.code.startsWith("53"));

  const totalRevenue = round4(revenueAccounts.reduce((s, a) => dAdd(s, a.balance), 0));
  const totalOperatingRevenue = round4(operatingRevenueAccounts.reduce((s, a) => dAdd(s, a.balance), 0));
  const totalOtherIncome = round4(otherIncomeAccounts.reduce((s, a) => dAdd(s, a.balance), 0));
  const totalCogs = round4(cogsAccounts.reduce((s, a) => dAdd(s, a.balance), 0));
  const grossProfit = round4(dSub(totalRevenue, totalCogs));
  const totalOperatingExpenses = round4(opexAccounts.reduce((s, a) => dAdd(s, a.balance), 0));
  const operatingProfit = round4(dSub(dSub(totalOperatingRevenue, totalCogs), totalOperatingExpenses));
  const totalAdminExpenses = round4(adminAccounts.reduce((s, a) => dAdd(s, a.balance), 0));
  const totalOtherExpenses = round4(otherExpenseAccounts.reduce((s, a) => dAdd(s, a.balance), 0));
  const totalExpenses = round4(dAdd(dAdd(totalCogs, totalOperatingExpenses), totalOtherExpenses));
  const netProfit = round4(dSub(totalRevenue, totalExpenses));

  // Anchor project P&L breakdown consistently with Income Statement range
  let asOfEnd: Date | undefined;
  if (filters.toDate) {
    asOfEnd = new Date(filters.toDate);
    if (typeof filters.toDate === "string" && filters.toDate.length <= 10) {
      asOfEnd.setUTCHours(23, 59, 59, 999);
    }
  }
  const bsFromDate = await resolveLatestRolloverAnchorDate(db, asOfEnd);
  const effectivePnlFilters: FinancialReportFilters =
    !filters.fromDate && !filters.includeYearEndClosing && bsFromDate
      ? { ...scopedFilters, fromDate: bsFromDate, includeYearEndClosing: false }
      : scopedFilters;

  // Per-project P&L and Budget Variance
  const projects = await db.project.findMany({
    orderBy: { code: "asc" },
    include: { subProjects: true, harvestCycles: true },
  });

  const postedLinesWithAccount = await db.journalEntryLine.findMany({
    where: buildPostedLineWhere(effectivePnlFilters),
    include: { account: { select: { type: true, code: true } } },
  });

  const projectBreakdown = projects.map((proj) => {
    const pLines = postedLinesWithAccount.filter((l) => l.projectId === proj.id);
    const rev = round4(
      pLines
        .filter((l) => l.account.type === "REVENUE")
        .reduce((s, l) => dAdd(s, dSub(toNum(l.creditBase), toNum(l.debitBase)), 4), 0)
    );
    const cogs = round4(
      pLines
        .filter((l) => l.account.type === "EXPENSE" && l.account.code.startsWith("51"))
        .reduce((s, l) => dAdd(s, dSub(toNum(l.debitBase), toNum(l.creditBase)), 4), 0)
    );
    const opex = round4(
      pLines
        .filter((l) => l.account.type === "EXPENSE" && !l.account.code.startsWith("51"))
        .reduce((s, l) => dAdd(s, dSub(toNum(l.debitBase), toNum(l.creditBase)), 4), 0)
    );
    const actualCost = round4(dAdd(cogs, opex));
    const budget = round4(toNum(proj.budgetTotal) || toNum(proj.estimatedValue));
    const variance = round4(dSub(budget, actualCost));
    const utilizationPct = budget > 0 ? round4(dMul(dDiv(actualCost, budget, 6), 100)) : 0;

    return {
      projectId: proj.id,
      code: proj.code,
      nameAr: proj.nameAr,
      nameEn: proj.nameEn,
      budgetTotal: budget,
      revenue: rev,
      cogs,
      operatingExpenses: opex,
      actualCost,
      netProfit: round4(dSub(rev, actualCost)),
      variance,
      utilizationPct,
      isOverBudget: actualCost > budget && budget > 0,
    };
  });

  const subProjectBreakdown = projects.flatMap((proj) =>
    proj.subProjects
      .filter((sp) => !filters.subProjectId || filters.subProjectId === "ALL" || sp.id === filters.subProjectId)
      .map((sp) => {
        const spLines = postedLinesWithAccount.filter((l) => l.subProjectId === sp.id);
        const rev = round4(
          spLines
            .filter((l) => l.account.type === "REVENUE")
            .reduce((s, l) => dAdd(s, dSub(toNum(l.creditBase), toNum(l.debitBase)), 4), 0)
        );
        const cogs = round4(
          spLines
            .filter((l) => l.account.type === "EXPENSE" && l.account.code.startsWith("51"))
            .reduce((s, l) => dAdd(s, dSub(toNum(l.debitBase), toNum(l.creditBase)), 4), 0)
        );
        const opex = round4(
          spLines
            .filter((l) => l.account.type === "EXPENSE" && !l.account.code.startsWith("51"))
            .reduce((s, l) => dAdd(s, dSub(toNum(l.debitBase), toNum(l.creditBase)), 4), 0)
        );
        const actualCost = round4(dAdd(cogs, opex));
        const budget = round4(toNum(sp.budget) || 0);
        const variance = round4(dSub(budget, actualCost));
        const utilizationPct = budget > 0 ? round4(dMul(dDiv(actualCost, budget, 6), 100)) : 0;

        return {
          subProjectId: sp.id,
          projectId: proj.id,
          projectCode: proj.code,
          projectNameAr: proj.nameAr,
          code: sp.code,
          nameAr: sp.nameAr,
          nameEn: sp.nameEn,
          budgetTotal: budget,
          budget,
          revenue: rev,
          cogs,
          operatingExpenses: opex,
          actualCost,
          netProfit: round4(dSub(rev, actualCost)),
          variance,
          utilizationPct,
          isOverBudget: actualCost > budget && budget > 0,
          status: sp.status,
        };
      })
  );

  // Balance Sheet: cumulative up to toDate (ignores fromDate), anchored ONLY at latest fiscal-year rollover OPENING entry <= toDate
  const sameAsReportRange = !filters.fromDate && !bsFromDate && !filters.includeYearEndClosing;
  const bsFlat = sameAsReportRange
    ? flat
    : (
      await getCoaTreeWithBalances(
        {
          ...scopedFilters,
          fromDate: bsFromDate,
          includeYearEndClosing: false,
        },
        db
      )
    ).flat;
  const bsPostingRows = bsFlat.filter((n) => n.isPosting);
  const bsRevenue = round4(
    bsPostingRows
      .filter((n) => n.type === "REVENUE")
      .reduce((s, a) => dAdd(s, a.balance), 0)
  );
  const bsExpenses = round4(
    bsPostingRows
      .filter((n) => n.type === "EXPENSE")
      .reduce((s, a) => dAdd(s, a.balance), 0)
  );
  const bsNetProfit = round4(dSub(bsRevenue, bsExpenses));

  const assetAccounts = bsPostingRows.filter((n) => n.type === "ASSET" && Math.abs(n.balance) > 0.0001);
  const liabilityAccounts = bsPostingRows.filter((n) => n.type === "LIABILITY" && Math.abs(n.balance) > 0.0001);
  const equityAccounts = bsPostingRows.filter((n) => n.type === "EQUITY" && Math.abs(n.balance) > 0.0001);

  const totalAssets = round4(assetAccounts.reduce((s, a) => dAdd(s, a.balance), 0));
  const totalLiabilities = round4(liabilityAccounts.reduce((s, a) => dAdd(s, a.balance), 0));
  const contributedEquity = round4(equityAccounts.reduce((s, a) => dAdd(s, a.balance), 0));
  const totalEquity = round4(dAdd(contributedEquity, bsNetProfit));
  const liabilitiesPlusEquity = round4(dAdd(totalLiabilities, totalEquity));
  const isBalanceSheetBalanced = Math.abs(dSub(totalAssets, liabilitiesPlusEquity)) <= 0.005;

  return {
    filters: {
      fromDate: filters.fromDate || null,
      toDate: filters.toDate || null,
      projectId: filters.projectId || "ALL",
      subProjectId: filters.subProjectId || "ALL",
      maxLevel,
      includeYearEndClosing: Boolean(filters.includeYearEndClosing),
    },
    trialBalance: {
      rows: trialBalanceRows,
      totalDebits: totalLedgerDebits,
      totalCredits: totalLedgerCredits,
      ...(filters.fromDate
        ? {
          hasOpeningColumns: true,
          totalOpeningDebits,
          totalOpeningCredits,
          totalPeriodDebits: totalLedgerDebits,
          totalPeriodCredits: totalLedgerCredits,
          totalEndingDebits,
          totalEndingCredits,
        }
        : {}),
      difference: round4(dSub(totalLedgerDebits, totalLedgerCredits)),
      isBalanced: isTrialBalanced,
    },
    incomeStatement: {
      revenueLines: revenueAccounts,
      operatingRevenueLines: operatingRevenueAccounts,
      otherIncomeLines: otherIncomeAccounts,
      cogsLines: cogsAccounts,
      operatingExpenseLines: opexAccounts,
      otherExpenseLines: otherExpenseAccounts,
      adminExpenseLines: adminAccounts,
      totalRevenue,
      totalOperatingRevenue,
      totalOtherIncome,
      totalCogs,
      grossProfit,
      totalOperatingExpenses,
      operatingProfit,
      totalAdminExpenses,
      totalOtherExpenses,
      totalExpenses,
      netProfit,
      projectBreakdown,
      subProjectBreakdown,
    },
    balanceSheet: {
      assetLines: assetAccounts,
      liabilityLines: liabilityAccounts,
      equityLines: equityAccounts,
      currentYearNetProfit: bsNetProfit,
      totalAssets,
      totalLiabilities,
      contributedEquity,
      totalEquity,
      liabilitiesPlusEquity,
      isBalanced: isBalanceSheetBalanced,
    },
  };
}

// =========================================================================
// PHASE 2: AUDIT DIFF, TREASURY & BANKING ENGINE, ACQUISITIONS & EDITS
// =========================================================================

export async function recordAuditDiffTx(
  tx: Prisma.TransactionClient,
  input: {
    userId?: string | null;
    action: "CREATE" | "UPDATE" | "POST" | "VOID" | "LOCK" | "RECONCILE";
    entity: string;
    entityId: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
    note?: string;
  }
) {
  const actorId = await resolveActorId(tx, input.userId ?? undefined);
  return tx.auditLog.create({
    data: {
      userId: actorId,
      action: input.action,
      entity: input.entity,
      entityId: input.entityId,
      details: {
        before: (input.before ?? {}) as Prisma.InputJsonValue,
        after: (input.after ?? {}) as Prisma.InputJsonValue,
        ...(input.note ? { note: input.note } : {}),
      },
    },
  });
}

export interface CreateTreasuryAccountInput {
  type: "VAULT" | "BANK" | "WALLET";
  nameAr: string;
  nameEn?: string;
  currency?: string;
  providerNameAr?: string;
  providerNameEn?: string;
  accountHolderName?: string;
  accountNumber?: string;
  ibanOrSwift?: string;
  branchOrAgent?: string;
  transferFeePercent?: number;
  dailyLimit?: number;
  openingBalance?: number;
  openingDate?: Date | string;
  isDefaultReceipts?: boolean;
  isDefaultPayments?: boolean;
  isActive?: boolean;
  notes?: string;
  costCenterId?: string | null;
  createdById?: string;
  gatewayProvider?: string;
  gatewayMerchantId?: string;
  gatewayEndpointUrl?: string;
  gatewayCredentialsEnc?: string;
  isSandbox?: boolean;
  linkedPaymentReceiptId?: string | null;
  tenantSlug?: string | null;
  tx?: Prisma.TransactionClient;
}

export async function createTreasuryAccount(input: CreateTreasuryAccountInput) {
  return runAtomic(input.tx, async (tx) => {
    const type = (input.type || "VAULT").toUpperCase() as "VAULT" | "BANK" | "WALLET";
    if (type !== "VAULT" && type !== "BANK" && type !== "WALLET") {
      throw new Error("INVALID_TREASURY_TYPE");
    }
    const nameAr = input.nameAr.trim();
    if (!nameAr) throw new Error("TREASURY_NAME_REQUIRED");
    const nameEn = (input.nameEn || nameAr).trim();
    const currency = (input.currency || "YER").toUpperCase();
    const rate = await getExchangeRateToYER(tx, currency);
    const openingBalance = Math.max(0, round4(Number(input.openingBalance) || 0));
    const openingYER = round4(openingBalance * rate);

    const treasuryId = crypto.randomUUID();
    const parentControlCode = type === "VAULT" ? "111190" : "111290";
    const prov = await provisionEntityGen6AccountAndCostCenter(
      {
        entityType: "TREASURY",
        entityId: treasuryId,
        nameAr,
        nameEn,
        parentControlCode,
        costCenterId: input.costCenterId ?? null,
      },
      tx
    );
    const accountId = prov.account.id;

    const count = await tx.treasuryAccount.count();
    const prefix = type === "VAULT" ? "TR-VAULT" : type === "BANK" ? "TR-BANK" : "TR-WAL";
    const code = `${prefix}-${String(count + 1).padStart(2, "0")}-${Date.now().toString().slice(-3)}`;

    if (input.isDefaultReceipts) {
      await tx.treasuryAccount.updateMany({ data: { isDefaultReceipts: false } });
    }
    if (input.isDefaultPayments) {
      await tx.treasuryAccount.updateMany({ data: { isDefaultPayments: false } });
    }

    const created = await tx.treasuryAccount.create({
      data: {
        id: treasuryId,
        code,
        name: `${nameAr} (${nameEn})`,
        nameAr,
        nameEn,
        type,
        providerNameAr: input.providerNameAr?.trim() || nameAr,
        providerNameEn: input.providerNameEn?.trim() || nameEn,
        accountHolderName: input.accountHolderName?.trim() || "",
        accountNumber: input.accountNumber?.trim() || code,
        ibanOrSwift: input.ibanOrSwift?.trim() || "",
        branchOrAgent: input.branchOrAgent?.trim() || "",
        transferFeePercent: Math.max(0, Number(input.transferFeePercent) || 0),
        dailyLimit: Math.max(0, Number(input.dailyLimit) || 0),
        isDefaultReceipts: Boolean(input.isDefaultReceipts),
        isDefaultPayments: Boolean(input.isDefaultPayments),
        isActive: input.isActive !== undefined ? Boolean(input.isActive) : true,
        notes: input.notes?.trim() || "",
        accountId,
        currency,
        currencyCode: currency,
        balance: openingBalance,
        balanceYER: openingYER,
        gatewayProvider: input.gatewayProvider?.trim() || "MANUAL",
        gatewayMerchantId: input.gatewayMerchantId?.trim() || null,
        gatewayEndpointUrl: input.gatewayEndpointUrl?.trim() || null,
        gatewayCredentialsEnc: input.gatewayCredentialsEnc?.trim() || null,
        isSandbox: input.isSandbox !== undefined ? Boolean(input.isSandbox) : true,
      },
      include: { account: true },
    });

    let journalEntry = null;
    if (openingBalance > 0) {
      journalEntry = await postJournalEntry({
        tx,
        date: input.openingDate ? new Date(input.openingDate) : new Date(),
        reference: `OB-${created.code}`,
        narrationAr: `رصيد افتتاحي لحساب الخزينة: ${nameAr}`,
        narrationEn: `Opening Balance for Treasury Account: ${nameEn}`,
        sourceType: "TREASURY_OPENING",
        sourceId: created.id,
        costCenterId: input.costCenterId ?? prov.account.defaultCostCenterId ?? null,
        createdById: input.createdById,
        status: "POSTED",
        lines: [
          {
            accountId: created.accountId,
            debit: openingBalance,
            currency,
            exchangeRate: rate,
            memo: `رصيد افتتاحي - ${nameAr}`,
          },
          {
            accountCode: (await getControlAccountsTx(tx)).capitalAccount || "311101",
            credit: openingBalance,
            currency,
            exchangeRate: rate,
            memo: `مقابل رصيد افتتاحي - ${nameAr}`,
          },
        ],
      });
      if (journalEntry.status !== "POSTED") {
        await tx.treasuryAccount.update({
          where: { id: created.id },
          data: { balance: 0, balanceYER: 0 },
        });
      }
    }

    await recordAuditDiffTx(tx, {
      userId: input.createdById,
      action: "CREATE",
      entity: "TreasuryAccount",
      entityId: created.id,
      before: null,
      after: {
        code: created.code,
        type: created.type,
        nameAr: created.nameAr,
        currency: created.currency,
        openingBalance,
      },
    });

    return { treasury: created, journalEntry };
  });
}

export interface UpdateTreasuryAccountInput {
  id: string;
  nameAr?: string;
  nameEn?: string;
  type?: "VAULT" | "BANK" | "WALLET";
  providerNameAr?: string;
  providerNameEn?: string;
  accountHolderName?: string;
  accountNumber?: string;
  ibanOrSwift?: string;
  branchOrAgent?: string;
  transferFeePercent?: number;
  dailyLimit?: number;
  isDefaultReceipts?: boolean;
  isDefaultPayments?: boolean;
  isActive?: boolean;
  notes?: string;
  createdById?: string;
  gatewayProvider?: string;
  gatewayMerchantId?: string;
  gatewayEndpointUrl?: string;
  gatewayCredentialsEnc?: string;
  isSandbox?: boolean;
  linkedPaymentReceiptId?: string | null;
  tenantSlug?: string | null;
  tx?: Prisma.TransactionClient;
}

export async function updateTreasuryAccount(input: UpdateTreasuryAccountInput) {
  return runAtomic(input.tx, async (tx) => {
    const existing = await tx.treasuryAccount.findUnique({
      where: { id: input.id },
      include: { account: true },
    });
    if (!existing) throw new Error("TREASURY_NOT_FOUND");

    if (input.isDefaultReceipts === true) {
      await tx.treasuryAccount.updateMany({
        where: { id: { not: existing.id } },
        data: { isDefaultReceipts: false },
      });
    }
    if (input.isDefaultPayments === true) {
      await tx.treasuryAccount.updateMany({
        where: { id: { not: existing.id } },
        data: { isDefaultPayments: false },
      });
    }

    const nextNameAr = input.nameAr !== undefined ? input.nameAr.trim() : existing.nameAr;
    const nextNameEn = input.nameEn !== undefined ? input.nameEn.trim() : existing.nameEn;

    const updated = await tx.treasuryAccount.update({
      where: { id: existing.id },
      data: {
        ...(input.type ? { type: input.type } : {}),
        ...(input.nameAr !== undefined || input.nameEn !== undefined
          ? {
            name: `${nextNameAr} (${nextNameEn})`,
            nameAr: nextNameAr,
            nameEn: nextNameEn,
          }
          : {}),
        ...(input.providerNameAr !== undefined ? { providerNameAr: input.providerNameAr.trim() } : {}),
        ...(input.providerNameEn !== undefined ? { providerNameEn: input.providerNameEn.trim() } : {}),
        ...(input.accountHolderName !== undefined ? { accountHolderName: input.accountHolderName.trim() } : {}),
        ...(input.accountNumber !== undefined ? { accountNumber: input.accountNumber.trim() } : {}),
        ...(input.ibanOrSwift !== undefined ? { ibanOrSwift: input.ibanOrSwift.trim() } : {}),
        ...(input.branchOrAgent !== undefined ? { branchOrAgent: input.branchOrAgent.trim() } : {}),
        ...(input.transferFeePercent !== undefined
          ? { transferFeePercent: Math.max(0, Number(input.transferFeePercent) || 0) }
          : {}),
        ...(input.dailyLimit !== undefined ? { dailyLimit: Math.max(0, Number(input.dailyLimit) || 0) } : {}),
        ...(input.isDefaultReceipts !== undefined ? { isDefaultReceipts: Boolean(input.isDefaultReceipts) } : {}),
        ...(input.isDefaultPayments !== undefined ? { isDefaultPayments: Boolean(input.isDefaultPayments) } : {}),
        ...(input.isActive !== undefined ? { isActive: Boolean(input.isActive) } : {}),
        ...(input.notes !== undefined ? { notes: input.notes.trim() } : {}),
        ...(input.gatewayProvider !== undefined ? { gatewayProvider: input.gatewayProvider.trim() } : {}),
        ...(input.gatewayMerchantId !== undefined ? { gatewayMerchantId: input.gatewayMerchantId.trim() || null } : {}),
        ...(input.gatewayEndpointUrl !== undefined ? { gatewayEndpointUrl: input.gatewayEndpointUrl.trim() || null } : {}),
        ...(input.gatewayCredentialsEnc !== undefined ? { gatewayCredentialsEnc: input.gatewayCredentialsEnc.trim() || null } : {}),
        ...(input.isSandbox !== undefined ? { isSandbox: Boolean(input.isSandbox) } : {}),
      },
      include: { account: true },
    });

    if (input.nameAr !== undefined || input.nameEn !== undefined) {
      await tx.account.update({
        where: { id: existing.accountId },
        data: { nameAr: nextNameAr, nameEn: nextNameEn },
      });
    }

    await recordAuditDiffTx(tx, {
      userId: input.createdById,
      action: "UPDATE",
      entity: "TreasuryAccount",
      entityId: existing.id,
      before: {
        nameAr: existing.nameAr,
        type: existing.type,
        accountNumber: existing.accountNumber,
        transferFeePercent: existing.transferFeePercent,
        isDefaultReceipts: existing.isDefaultReceipts,
        isDefaultPayments: existing.isDefaultPayments,
        isActive: existing.isActive,
      },
      after: {
        nameAr: updated.nameAr,
        type: updated.type,
        accountNumber: updated.accountNumber,
        transferFeePercent: updated.transferFeePercent,
        isDefaultReceipts: updated.isDefaultReceipts,
        isDefaultPayments: updated.isDefaultPayments,
        isActive: updated.isActive,
      },
    });

    return updated;
  });
}

export interface TreasuryGlSyncRow {
  treasuryId: string;
  code: string;
  currency: string;
  previousBalance: number;
  previousBalanceYER: number;
  glBalance: number;
  glBalanceYER: number;
  varianceForeign: number;
  varianceYER: number;
  updated: boolean;
}

/**
 * Reconciles & synchronizes stored TreasuryAccount balances (`balance`, `balanceYER`)
 * against posted GL JournalEntryLines on each treasury's linked Control/Gen-6 GL account.
 */
export async function syncTreasuryBalancesFromGlTx(
  tx: Prisma.TransactionClient | typeof prisma = prisma
): Promise<TreasuryGlSyncRow[]> {
  const treasuries = await tx.treasuryAccount.findMany({ orderBy: { id: "asc" } });
  const anchorDate = await resolveLatestRolloverAnchorDate(tx);
  const results: TreasuryGlSyncRow[] = [];

  for (const tr of treasuries) {
    const trCur = (tr.currency || "YER").toUpperCase();
    const lines = await tx.journalEntryLine.findMany({
      where: {
        accountId: tr.accountId,
        journalEntry: {
          status: "POSTED",
          documentStatus: "POSTED",
          entryType: { not: "YEAR_END_CLOSING" },
          ...(anchorDate ? { date: { gte: anchorDate } } : {}),
        },
      },
      select: {
        debit: true,
        credit: true,
        foreignDebit: true,
        foreignCredit: true,
        debitBase: true,
        creditBase: true,
        baseDebit: true,
        baseCredit: true,
        currency: true,
        currencyCode: true,
      },
    });

    let glBase = 0;
    let glForeign = 0;
    for (const l of lines) {
      const drBase = toNum(l.baseDebit) || toNum(l.debitBase);
      const crBase = toNum(l.baseCredit) || toNum(l.creditBase);
      glBase = dAdd(glBase, dSub(drBase, crBase, 4), 4);

      if (trCur !== "YER") {
        const lineCur = (l.currencyCode || l.currency || "YER").toUpperCase();
        if (lineCur === trCur) {
          const drFor = toNum(l.foreignDebit) || toNum(l.debit);
          const crFor = toNum(l.foreignCredit) || toNum(l.credit);
          glForeign = dAdd(glForeign, dSub(drFor, crFor, 4), 4);
        } else {
          const rate = await getExchangeRateToYER(tx, trCur);
          glForeign = dAdd(glForeign, dDiv(dSub(drBase, crBase, 4), rate, 4), 4);
        }
      }
    }

    const glBalanceYER = round4Decimal(glBase);
    const glBalance = trCur === "YER" ? glBalanceYER : round4Decimal(glForeign);
    const prevBal = round4Decimal(toNum(tr.balance));
    const prevYER = round4Decimal(toNum(tr.balanceYER));
    const varianceForeign = round4Decimal(dSub(glBalance, prevBal, 4));
    const varianceYER = round4Decimal(dSub(glBalanceYER, prevYER, 4));
    const needsUpdate = Math.abs(varianceForeign) > 0.005 || Math.abs(varianceYER) > 0.005;

    if (needsUpdate) {
      await tx.treasuryAccount.update({
        where: { id: tr.id },
        data: {
          balance: glBalance,
          balanceYER: glBalanceYER,
        },
      });
    }

    results.push({
      treasuryId: tr.id,
      code: tr.code,
      currency: trCur,
      previousBalance: prevBal,
      previousBalanceYER: prevYER,
      glBalance,
      glBalanceYER,
      varianceForeign,
      varianceYER,
      updated: needsUpdate,
    });
  }

  return results;
}

export interface TreasuryTransferInput {
  fromTreasuryId: string;
  toTreasuryId: string;
  amount: number;
  feeAmount?: number;
  applyDefaultFee?: boolean;
  exchangeRateOverride?: number;
  date?: Date | string;
  reference?: string;
  notes?: string;
  costCenterId?: string | null;
  createdById?: string;
  tx?: Prisma.TransactionClient;
}

export async function transferBetweenTreasuries(input: TreasuryTransferInput) {
  return runAtomic(input.tx, async (tx) => {
    if (input.fromTreasuryId === input.toTreasuryId) {
      throw new Error("SAME_TREASURY_TRANSFER");
    }
    const from = await tx.treasuryAccount.findUnique({
      where: { id: input.fromTreasuryId },
      include: { account: { select: { defaultCostCenterId: true } } },
    });
    const to = await tx.treasuryAccount.findUnique({
      where: { id: input.toTreasuryId },
      include: { account: { select: { defaultCostCenterId: true } } },
    });
    if (!from || !to) throw new Error("TREASURY_NOT_FOUND");

    const amount = round4(Number(input.amount) || 0);
    if (amount <= 0) throw new Error("INVALID_TRANSFER_AMOUNT");

    const transferDate = input.date ? new Date(input.date) : new Date();
    const fromRate =
      input.exchangeRateOverride && input.exchangeRateOverride > 0
        ? input.exchangeRateOverride
        : await getExchangeRateToYER(tx, from.currency, transferDate);
    const toRate = await getExchangeRateToYER(tx, to.currency, transferDate);

    const fromFeePct = toNum(from.transferFeePercent);
    const feeInFromCurr =
      input.feeAmount !== undefined
        ? Math.max(0, round4(Number(input.feeAmount) || 0))
        : input.applyDefaultFee && fromFeePct > 0
          ? round4(dMul(amount, fromFeePct) / 100)
          : 0;

    const transferYER = round4(dMul(amount, fromRate));
    const feeYER = round4(dMul(feeInFromCurr, fromRate));
    const totalOutFrom = round4(dAdd(amount, feeInFromCurr));
    const totalOutYER = round4(dAdd(transferYER, feeYER));
    const creditedToAmount = round4(dDiv(transferYER, toRate));
    // Use effective rate on destination FX leg so DebitBase === transferYER without rounding drift
    const toEffectiveRate = creditedToAmount > 0 ? transferYER / creditedToAmount : toRate;

    const controlAccounts = await getControlAccountsTx(tx);
    const toCcId = input.costCenterId ?? to.account?.defaultCostCenterId ?? null;
    const fromCcId = input.costCenterId ?? from.account?.defaultCostCenterId ?? null;
    const lines: JournalLineInput[] = [
      {
        accountId: to.accountId,
        debit: creditedToAmount,
        currency: to.currency,
        exchangeRate: toEffectiveRate,
        costCenterId: toCcId,
        memo: `تحويل وارد من ${from.nameAr}`,
      },
      ...(feeInFromCurr > 0
        ? [
          {
            accountCode: controlAccounts.bankFeeAccount || "531201",
            debit: feeInFromCurr,
            currency: from.currency,
            exchangeRate: fromRate,
            costCenterId: fromCcId,
            memo: `رسوم تحويل بين الخزائن (${from.nameAr} -> ${to.nameAr})`,
          },
        ]
        : []),
      {
        accountId: from.accountId,
        credit: totalOutFrom,
        currency: from.currency,
        exchangeRate: fromRate,
        costCenterId: fromCcId,
        memo: input.notes || `تحويل صادر إلى ${to.nameAr}`,
      },
    ];

    const je = await postJournalEntry({
      tx,
      date: input.date ? new Date(input.date) : new Date(),
      reference: input.reference || `TRF-${Date.now().toString().slice(-6)}`,
      narrationAr: `تحويل مالي من ${from.nameAr} إلى ${to.nameAr}${feeInFromCurr > 0 ? ` (شامل رسوم ${feeInFromCurr} ${from.currency})` : ""}`,
      narrationEn: `Treasury Transfer: ${from.nameEn} -> ${to.nameEn}`,
      sourceType: "TREASURY_TRANSFER",
      sourceId: `${from.id}->${to.id}`,
      costCenterId: input.costCenterId ?? null,
      createdById: input.createdById,
      status: "POSTED",
      lines,
    });

    if (je.status === "POSTED") {
      await tx.treasuryAccount.update({
        where: { id: from.id },
        data: {
          balance: round4(dSub(toNum(from.balance), totalOutFrom)),
          balanceYER: round4(dSub(toNum(from.balanceYER), totalOutYER)),
        },
      });

      await tx.treasuryAccount.update({
        where: { id: to.id },
        data: {
          balance: round4(dAdd(toNum(to.balance), creditedToAmount)),
          balanceYER: round4(dAdd(toNum(to.balanceYER), transferYER)),
        },
      });
    }

    await recordAuditDiffTx(tx, {
      userId: input.createdById,
      action: "POST",
      entity: "TreasuryTransfer",
      entityId: je.id,
      before: { fromBalance: toNum(from.balance), toBalance: toNum(to.balance) },
      after: {
        fromBalance: round4(toNum(from.balance) - totalOutFrom),
        toBalance: round4(toNum(to.balance) + creditedToAmount),
        amount,
        feeInFromCurr,
        transferYER,
      },
    });

    return {
      journalEntry: je,
      transferYER,
      feeYER,
      creditedToAmount,
      fromCurrency: from.currency,
      toCurrency: to.currency,
    };
  });
}

export async function getTreasuryLedgerAndReconcile(treasuryId: string) {
  const treasury = await prisma.treasuryAccount.findUnique({
    where: { id: treasuryId },
    include: { account: true },
  });
  if (!treasury) throw new Error("TREASURY_NOT_FOUND");

  const anchorDate = await resolveLatestRolloverAnchorDate(prisma);

  const [lines, logs, stmtMatchedLines] = await Promise.all([
    prisma.journalEntryLine.findMany({
      where: {
        accountId: treasury.accountId,
        journalEntry: {
          status: "POSTED",
          documentStatus: "POSTED",
          entryType: { not: "YEAR_END_CLOSING" },
          ...(anchorDate ? { date: { gte: anchorDate } } : {}),
        },
      },
      include: {
        journalEntry: {
          select: {
            id: true,
            entryNumber: true,
            date: true,
            reference: true,
            narrationAr: true,
            sourceType: true,
          },
        },
      },
      orderBy: { journalEntry: { date: "desc" } },
    }),
    prisma.auditLog.findMany({
      where: {
        entity: "TreasuryAccount",
        entityId: treasuryId,
        action: "RECONCILE",
      },
      orderBy: { timestamp: "desc" },
      take: 25,
    }),
    prisma.bankReconciliationLine
      .findMany({
        where: {
          statement: { treasuryId },
          matchStatus: { in: ["MATCHED", "ADJUSTMENT_POSTED"] },
          matchedJournalEntryId: { not: null },
        },
        select: { matchedJournalEntryId: true },
      })
      .catch(() => [] as Array<{ matchedJournalEntryId: string | null }>),
  ]);

  const reconciledEntryIds = new Set<string>();
  for (const ml of stmtMatchedLines) {
    if (ml.matchedJournalEntryId) reconciledEntryIds.add(ml.matchedJournalEntryId);
  }
  for (let i = logs.length - 1; i >= 0; i--) {
    const d = logs[i].details as Record<string, unknown> | null;
    if (d && Array.isArray(d.reconciledEntryIds)) {
      for (const id of d.reconciledEntryIds) reconciledEntryIds.add(String(id));
    }
    if (d && typeof d.toggleEntryId === "string") {
      if (d.reconciled) reconciledEntryIds.add(d.toggleEntryId);
      else reconciledEntryIds.delete(d.toggleEntryId);
    }
  }

  const glBookBalanceYER = round4(
    lines.reduce((s, l) => s + toNum(l.debitBase) - toNum(l.creditBase), 0)
  );

  return {
    treasury: {
      id: treasury.id,
      code: treasury.code,
      nameAr: treasury.nameAr,
      nameEn: treasury.nameEn,
      type: treasury.type,
      currency: treasury.currency,
      balance: toNum(treasury.balance),
      balanceYER: toNum(treasury.balanceYER),
      glBookBalanceYER,
      varianceYER: round4(dSub(toNum(treasury.balanceYER), glBookBalanceYER)),
    },
    entries: lines.map((l) => ({
      lineId: l.id,
      journalEntryId: l.journalEntry.id,
      entryNumber: l.journalEntry.entryNumber,
      date: l.journalEntry.date.toISOString(),
      reference: l.journalEntry.reference,
      narrationAr: l.journalEntry.narrationAr,
      sourceType: l.journalEntry.sourceType,
      debit: toNum(l.debit),
      credit: toNum(l.credit),
      debitBase: toNum(l.debitBase),
      creditBase: toNum(l.creditBase),
      reconciled: reconciledEntryIds.has(l.journalEntry.id),
    })),
    reconciliationHistory: logs.map((l) => ({
      id: l.id,
      timestamp: l.timestamp.toISOString(),
      details: l.details,
    })),
  };
}

export async function reconcileTreasuryAccount(input: {
  treasuryId: string;
  statementBalance?: number;
  statementDate?: string;
  toggleEntryId?: string;
  reconciled?: boolean;
  reconciledEntryIds?: string[];
  notes?: string;
  createdById?: string;
}) {
  const treasury = await prisma.treasuryAccount.findUnique({ where: { id: input.treasuryId } });
  if (!treasury) throw new Error("TREASURY_NOT_FOUND");

  const actorId = await resolveActorId(prisma, input.createdById);
  await prisma.auditLog.create({
    data: {
      userId: actorId,
      action: "RECONCILE",
      entity: "TreasuryAccount",
      entityId: treasury.id,
      details: {
        statementBalance: input.statementBalance ?? toNum(treasury.balance),
        statementDate: input.statementDate || new Date().toISOString().slice(0, 10),
        bookBalance: toNum(treasury.balance),
        difference:
          input.statementBalance !== undefined
            ? round4(Number(input.statementBalance) - toNum(treasury.balance))
            : 0,
        ...(input.toggleEntryId ? { toggleEntryId: input.toggleEntryId, reconciled: Boolean(input.reconciled) } : {}),
        ...(input.reconciledEntryIds ? { reconciledEntryIds: input.reconciledEntryIds } : {}),
        notes: input.notes || "",
      },
    },
  });

  return getTreasuryLedgerAndReconcile(treasury.id);
}

export interface GenerateAcquisitionBillInput {
  projectId: string;
  subProjectId?: string | null;
  acquisitionCycleId: string;
  vendorId?: string;
  amount?: number;
  currency?: string;
  date?: Date | string;
  dueDate?: Date | string | null;
  capitalizeAsset?: boolean;
  debitAccountId?: string | null;
  debitAccountCode?: string | null;
  customAccount?: CustomAccountInput | null;
  notes?: string;
  createdById?: string;
  tx?: Prisma.TransactionClient;
}

export async function generateAcquisitionBill(input: GenerateAcquisitionBillInput) {
  return runAtomic(input.tx, async (tx) => {
    const project = await tx.project.findUnique({
      where: { id: input.projectId },
      include: { ownerVendor: true },
    });
    if (!project) throw new Error("PROJECT_NOT_FOUND");

    const cycle = await tx.projectAcquisitionCycle.findUnique({
      where: { id: input.acquisitionCycleId },
    });
    if (!cycle || cycle.projectId !== project.id) {
      throw new Error("ACQUISITION_CYCLE_NOT_FOUND");
    }

    const vendorId = input.vendorId || project.vendorId;
    if (!vendorId) throw new Error("PROJECT_OWNER_VENDOR_REQUIRED");

    const amount = round4(Number(input.amount ?? cycle.contractAmount) || 0);
    if (amount <= 0) throw new Error("INVALID_ACQUISITION_AMOUNT");

    const currency = (input.currency || cycle.currency || "YER").toUpperCase();
    const poNumber = await nextSequenceCode(tx, "purchaseOrder", "PO-ACQ");
    const po = await tx.purchaseOrder.create({
      data: {
        poNumber,
        vendorId,
        projectId: project.id,
        subProjectId: input.subProjectId ?? null,
        acquisitionCycleId: cycle.id,
        date: input.date ? new Date(input.date) : new Date(),
        status: "APPROVED",
        subTotal: amount,
        taxTotal: 0,
        grandTotal: amount,
        currency,
        notes: input.notes || `أمر توريد واستحواذ: ${cycle.cycleTitle}`,
        items: {
          create: [
            {
              description: cycle.cycleTitle,
              unit: "عقد/دورة",
              quantity: 1,
              unitPrice: amount,
              totalPrice: amount,
            },
          ],
        },
      },
    });

    const defaultDebitCode = input.capitalizeAsset ? "121101" : "512101";

    const { bill, journalEntry } = await postVendorBill({
      tx,
      vendorId,
      projectId: project.id,
      subProjectId: input.subProjectId ?? null,
      purchaseOrderId: po.id,
      acquisitionCycleId: cycle.id,
      totalAmount: amount,
      currency,
      date: input.date || new Date(),
      dueDate: input.dueDate ?? cycle.endDate,
      debitAccountId: input.debitAccountId,
      debitAccountCode: input.debitAccountCode || defaultDebitCode,
      customAccount: input.customAccount,
      notes: input.notes || `استحقاق دورة استحواذ المشروع: ${cycle.cycleTitle}`,
      createdById: input.createdById,
    });

    return { purchaseOrder: po, bill, journalEntry };
  });
}

export async function postOwnerBatchPayment(input: {
  projectId: string;
  acquisitionCycleId?: string | null;
  vendorId?: string;
  billId?: string | null;
  treasuryId: string;
  amount: number;
  transferFee?: number;
  currency?: string;
  date?: Date | string;
  referenceNumber?: string;
  notes?: string;
  createdById?: string;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    const project = await tx.project.findUnique({ where: { id: input.projectId } });
    if (!project) throw new Error("PROJECT_NOT_FOUND");

    const vendorId = input.vendorId || project.vendorId;
    if (!vendorId) throw new Error("PROJECT_OWNER_VENDOR_REQUIRED");

    return postVendorPayment({
      tx,
      vendorId,
      billId: input.billId ?? null,
      projectId: project.id,
      acquisitionCycleId: input.acquisitionCycleId ?? null,
      treasuryId: input.treasuryId,
      amount: input.amount,
      transferFee: input.transferFee,
      currency: input.currency,
      date: input.date,
      referenceNumber: input.referenceNumber,
      notes: input.notes || `دفعة مجمعة لصاحب المشروع (${project.nameAr})`,
      createdById: input.createdById,
    });
  });
}

export async function updateJournalEntry(input: {
  id: string;
  date?: Date | string;
  reference?: string;
  narrationAr?: string;
  narrationEn?: string;
  projectId?: string | null;
  subProjectId?: string | null;
  lines?: JournalLineInput[];
  allowLockedAdjustment?: boolean;
  createdById?: string;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    const existing = await tx.journalEntry.findUnique({
      where: { id: input.id },
      include: { lines: true },
    });
    if (!existing) throw new Error("JOURNAL_NOT_FOUND");
    if (existing.status === "VOIDED" || existing.documentStatus === "VOIDED") {
      throw new Error("JOURNAL_ALREADY_VOIDED");
    }

    const isPendingApproval =
      existing.status === "PENDING_APPROVAL" || existing.documentStatus === "PENDING_APPROVAL";
    if (isPendingApproval) {
      throw new Error(
        "PENDING_APPROVAL_JOURNAL_IMMUTABLE: Cannot modify a journal entry while it is PENDING_APPROVAL. Return it for edit or reject it first."
      );
    }

    const isPosted =
      existing.status === "POSTED" ||
      (existing.status !== "DRAFT" &&
        existing.status !== "RETURNED_FOR_EDIT" &&
        existing.documentStatus === "POSTED");
    const nextDate = input.date ? new Date(input.date) : existing.date;
    const dateActuallyChanged =
      input.date !== undefined &&
      nextDate.toISOString().slice(0, 10) !== existing.date.toISOString().slice(0, 10);

    if (isPosted) {
      if (input.lines !== undefined) {
        throw new Error(
          "POSTED_JOURNAL_IMMUTABLE: Cannot modify lines, accounts, or amounts of a POSTED journal entry in-place. Reverse the entry or use a controlled amendment."
        );
      }
      if (dateActuallyChanged) {
        throw new Error(
          "POSTED_JOURNAL_IMMUTABLE: Cannot modify the posting date of a POSTED journal entry in-place. Reverse and re-post instead."
        );
      }
      if (
        (input.projectId !== undefined && input.projectId !== existing.projectId) ||
        (input.subProjectId !== undefined && input.subProjectId !== existing.subProjectId)
      ) {
        throw new Error(
          "POSTED_JOURNAL_IMMUTABLE: Cannot modify project or sub-project attribution of a POSTED journal entry in-place."
        );
      }
    }

    await assertCommercialPostingDateOpenTx(tx, existing.date, {
      allowSoftCloseOverride: Boolean(input.allowLockedAdjustment),
      allowPeriodLockOverride: Boolean(input.allowLockedAdjustment),
    });
    if (dateActuallyChanged) {
      await assertCommercialPostingDateOpenTx(tx, nextDate, {
        allowSoftCloseOverride: Boolean(input.allowLockedAdjustment),
        allowPeriodLockOverride: Boolean(input.allowLockedAdjustment),
      });
    }

    const nextNarrationAr = input.narrationAr?.trim() || existing.narrationAr;
    const nextNarrationEn =
      input.narrationEn !== undefined ? input.narrationEn?.trim() || null : existing.narrationEn;
    const nextReference = input.reference !== undefined ? input.reference.trim() : existing.reference;
    const nextProjectId = input.projectId !== undefined ? input.projectId : existing.projectId;
    const nextSubProjectId =
      input.subProjectId !== undefined ? input.subProjectId : existing.subProjectId;

    if (input.lines) {
      if (input.lines.length < 2) {
        throw new Error("JOURNAL_MIN_TWO_LINES: A journal entry must contain at least 2 lines.");
      }

      let totalDebitBase = 0;
      let totalCreditBase = 0;
      const preparedLines: Array<{
        accountId: string;
        debit: number;
        credit: number;
        currency: string;
        currencyCode: string;
        exchangeRate: number;
        foreignDebit: number;
        foreignCredit: number;
        debitBase: number;
        creditBase: number;
        baseDebit: number;
        baseCredit: number;
        memo: string;
        projectId: string | null;
        subProjectId: string | null;
        harvestCycleId: string | null;
        costCenterId: string | null;
      }> = [];

      const controlAccounts = await getControlAccountsTx(tx);
      const explicitCcIds = new Set<string>();
      for (const line of input.lines) {
        if (line.costCenterId) explicitCcIds.add(line.costCenterId);
        const account = await resolvePostingAccount(tx, line);
        const isDirectManualOrAi =
          existing.sourceType === "MANUAL" ||
          existing.sourceType === "RECURRING_JOURNAL" ||
          existing.sourceType === "AI_DOCUMENT_EXTRACT" ||
          (existing.sourceType || "").startsWith("AI_COPILOT_");
        if (isDirectManualOrAi && !input.allowLockedAdjustment) {
          const code = String(account.code || "").trim();
          const subType = String(account.subLedgerType || "NONE").toUpperCase();
          const whtRecCode = controlAccounts.whtReceivableAccount || "114401";
          const isProtectedControl =
            code.startsWith("1121") ||
            code.startsWith("2111") ||
            code.startsWith("113") ||
            code === "215101" ||
            code === "114301" ||
            code === "114401" ||
            code === whtRecCode ||
            code === "214101" ||
            code === "214201" ||
            subType === "CUSTOMER" ||
            subType === "VENDOR" ||
            subType === "INVENTORY" ||
            subType === "TAX";
          if (isProtectedControl) {
            throw new Error(
              `CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN: Account ${code} (${account.nameAr}) is a protected sub-ledger control account and cannot be posted to via ${existing.sourceType} journal entry.`
            );
          }
        }
        const debit = round4(Number(line.debit) || 0);
        const credit = round4(Number(line.credit) || 0);
        if (debit < 0 || credit < 0) throw new Error("NEGATIVE_LINE_AMOUNT");
        if (debit === 0 && credit === 0) throw new Error("ZERO_LINE_AMOUNT");
        if (debit > 0 && credit > 0) throw new Error("DUAL_SIDED_LINE");

        const currency = (line.currency || "YER").toUpperCase();
        const rate =
          currency === "YER"
            ? 1
            : line.exchangeRate && line.exchangeRate > 0
              ? line.exchangeRate
              : await getExchangeRateToYER(tx, currency, nextDate);
        const debitBase = dMul(debit, rate, 4);
        const creditBase = dMul(credit, rate, 4);
        totalDebitBase = dAdd(totalDebitBase, debitBase, 4);
        totalCreditBase = dAdd(totalCreditBase, creditBase, 4);

        const resolvedCostCenterId = resolveLineCostCenter({
          line: line.costCenterId,
          entry: existing.lines.find((l) => l.costCenterId)?.costCenterId ?? null,
          accountDefault: account.defaultCostCenterId,
        });

        preparedLines.push({
          accountId: account.id,
          debit,
          credit,
          currency,
          currencyCode: currency,
          exchangeRate: rate,
          foreignDebit: debit,
          foreignCredit: credit,
          debitBase,
          creditBase,
          baseDebit: debitBase,
          baseCredit: creditBase,
          memo: line.memo || nextNarrationAr,
          projectId: line.projectId !== undefined ? line.projectId : nextProjectId,
          subProjectId: line.subProjectId !== undefined ? line.subProjectId : nextSubProjectId,
          harvestCycleId: line.harvestCycleId ?? null,
          costCenterId: resolvedCostCenterId ?? null,
        });
      }

      const allResolvedCcIds = new Set<string>(explicitCcIds);
      for (const pl of preparedLines) {
        if (pl.costCenterId) allResolvedCcIds.add(pl.costCenterId);
      }
      if (allResolvedCcIds.size > 0) {
        const ccRows = await tx.costCenter.findMany({
          where: { id: { in: Array.from(allResolvedCcIds) } },
          select: { id: true, code: true, isActive: true, archivedAt: true },
        });
        const ccById = new Map(ccRows.map((c) => [c.id, c]));
        for (const ccId of explicitCcIds) {
          const row = ccById.get(ccId);
          if (!row || !row.isActive || row.archivedAt !== null) {
            throw new Error(`COST_CENTER_INACTIVE_OR_NOT_FOUND:${ccId}`);
          }
        }
        for (const pl of preparedLines) {
          if (pl.costCenterId) {
            const row = ccById.get(pl.costCenterId);
            if (!row || !row.isActive || row.archivedAt !== null) {
              pl.costCenterId = null;
            }
          }
        }
      }

      const isSingleBaseCurrency = preparedLines.every((l) => l.currency === "YER");
      const balanceTol = isSingleBaseCurrency ? 0.0001 : 0.005;
      if (Math.abs(dSub(totalDebitBase, totalCreditBase, 4)) > balanceTol) {
        throw new Error(
          `UNBALANCED_JOURNAL_ENTRY: Sum(Debits)=${totalDebitBase} !== Sum(Credits)=${totalCreditBase}`
        );
      }

      await tx.journalEntryLine.deleteMany({ where: { journalEntryId: existing.id } });
      await tx.journalEntryLine.createMany({
        data: preparedLines.map((l) => ({ ...l, journalEntryId: existing.id })),
      });
    }

    const updated = await tx.journalEntry.update({
      where: { id: existing.id },
      data: {
        date: nextDate,
        reference: nextReference,
        narrationAr: nextNarrationAr,
        narrationEn: nextNarrationEn,
        projectId: nextProjectId,
        subProjectId: nextSubProjectId,
      },
      include: {
        lines: { include: { account: true } },
        attachments: true,
      },
    });

    await recordAuditDiffTx(tx, {
      userId: input.createdById,
      action: "UPDATE",
      entity: "JournalEntry",
      entityId: existing.id,
      before: {
        date: existing.date.toISOString(),
        reference: existing.reference,
        narrationAr: existing.narrationAr,
        lines: existing.lines.map((l) => ({
          accountId: l.accountId,
          debit: Number(l.debit),
          credit: Number(l.credit),
          debitBase: Number(l.debitBase),
          creditBase: Number(l.creditBase),
          currency: l.currency,
          costCenterId: l.costCenterId,
        })),
      },
      after: {
        date: updated.date.toISOString(),
        reference: updated.reference,
        narrationAr: updated.narrationAr,
        lines: updated.lines.map((l) => ({
          accountId: l.accountId,
          debit: Number(l.debit),
          credit: Number(l.credit),
          debitBase: Number(l.debitBase),
          creditBase: Number(l.creditBase),
          currency: l.currency,
          costCenterId: l.costCenterId,
        })),
      },
    });

    return updated;
  });
}

export async function updateOperatingExpenseAtomic(input: {
  id: string;
  projectId?: string;
  subProjectId?: string | null;
  harvestName?: string;
  category?: string;
  subType?: string;
  quantity?: number;
  unitPrice?: number;
  date?: string;
  notes?: string;
  expenseAccountId?: string;
  expenseAccountCode?: string;
  customAccount?: CustomAccountInput;
  treasuryAccountId?: string;
  taxCodeId?: string | null;
  whtCodeId?: string | null;
  taxInclusive?: boolean;
  createdById?: string;
}) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.operatingExpense.findUnique({ where: { id: input.id } });
    if (!existing) throw new Error("EXPENSE_NOT_FOUND");

    await assertCommercialPostingDateOpenTx(tx, existing.expenseDate);

    const nextProjectId = input.projectId?.trim() || existing.projectId;
    const nextSubProjectId =
      input.subProjectId !== undefined
        ? input.subProjectId
          ? input.subProjectId.trim()
          : null
        : existing.subProjectId;
    const nextHarvest = input.harvestName?.trim() || existing.harvestName;
    const nextCycle = await tx.harvestCycle.findFirst({
      where: { projectId: nextProjectId, name: nextHarvest },
    });

    const nextCategory = input.category?.trim() || existing.category;
    const nextSubType = input.subType?.trim() || existing.subType;
    const nextQty = input.quantity !== undefined ? Number(input.quantity) : toNum(existing.quantity);
    const nextUnitPrice =
      input.unitPrice !== undefined ? Number(input.unitPrice) : toNum(existing.unitPrice);
    const nextRawTotal = computeOperatingExpenseTotal(nextQty, nextUnitPrice);
    const nextDate = input.date?.trim() || existing.expenseDate;
    if (nextDate !== existing.expenseDate) {
      await assertCommercialPostingDateOpenTx(tx, nextDate);
    }
    const nextNotes = input.notes !== undefined ? input.notes.trim() : existing.notes;
    const nextTaxCodeId = input.taxCodeId !== undefined ? input.taxCodeId : existing.taxCodeId;
    const nextWhtCodeId = input.whtCodeId !== undefined ? input.whtCodeId : null;
    const taxChanged =
      input.taxCodeId !== undefined && input.taxCodeId !== existing.taxCodeId ||
      Boolean(input.whtCodeId) ||
      input.taxInclusive !== undefined;

    const expDateObj = new Date(`${nextDate.slice(0, 10)}T10:00:00Z`);
    const nextTaxBreak = await computeDocumentTaxTx(tx, {
      baseAmount: nextRawTotal,
      taxCodeId: nextTaxCodeId,
      whtCodeId: nextWhtCodeId,
      taxInclusive: input.taxInclusive,
      asOfDate: expDateObj,
    });
    const nextGrossTotal = nextTaxBreak.grossAmount;

    const directionChanged = Boolean(
      input.expenseAccountId ||
      input.expenseAccountCode ||
      input.customAccount ||
      input.treasuryAccountId
    );

    const financialChanged =
      Math.abs(nextGrossTotal - toNum(existing.totalAmount)) > 0.005 ||
      nextCategory !== existing.category ||
      nextProjectId !== existing.projectId ||
      nextSubProjectId !== existing.subProjectId ||
      nextCycle?.id !== existing.harvestCycleId ||
      nextDate !== existing.expenseDate ||
      directionChanged ||
      taxChanged;

    let nextJournalEntryId = existing.journalEntryId;
    if (financialChanged) {
      if (existing.journalEntryId) {
        const oldJe = await tx.journalEntry.findUnique({
          where: { id: existing.journalEntryId },
          select: { id: true, status: true, isReversed: true, lines: true },
        });
        if (oldJe && oldJe.status === "PENDING_APPROVAL") {
          await tx.journalEntry.update({
            where: { id: oldJe.id },
            data: { status: "VOIDED", documentStatus: "VOIDED" },
          });
          await tx.approvalRequest.updateMany({
            where: { targetType: "OperatingExpense", targetId: existing.id, status: "PENDING" },
            data: { status: "REJECTED", reviewNotes: "تم الإلغاء تلقائياً بسبب تعديل المصروف" },
          });
        } else if (oldJe && oldJe.status === "POSTED" && !oldJe.isReversed) {
          await reverseJournalEntry({
            tx,
            journalEntryId: existing.journalEntryId,
            createdById: input.createdById,
            reason: `تعديل مصروف تشغيلي (${existing.subType})`,
            allowSubledgerReversal: true,
          });
        }
      }
      const je = await postOperatingExpenseJournalTx(tx, {
        expenseId: existing.id,
        projectId: nextProjectId,
        subProjectId: nextSubProjectId,
        harvestCycleId: nextCycle?.id ?? null,
        category: nextCategory,
        subType: nextSubType,
        totalAmount: nextRawTotal,
        date: nextDate,
        expenseAccountId: input.expenseAccountId,
        expenseAccountCode: input.expenseAccountCode,
        customAccount: input.customAccount,
        treasuryAccountId: input.treasuryAccountId,
        taxCodeId: nextTaxCodeId,
        whtCodeId: nextWhtCodeId,
        taxInclusive: input.taxInclusive,
        createdById: input.createdById,
      });
      nextJournalEntryId = je?.id ?? null;
      await syncTreasuryBalancesFromGlTx(tx);
    }

    const updated = await tx.operatingExpense.update({
      where: { id: existing.id },
      data: {
        projectId: nextProjectId,
        subProjectId: nextSubProjectId,
        harvestCycleId: nextCycle?.id ?? null,
        harvestName: nextHarvest,
        category: nextCategory,
        subType: nextSubType,
        quantity: nextQty,
        unitPrice: nextUnitPrice,
        taxCodeId: nextTaxCodeId ?? null,
        netAmount: nextTaxBreak.netAmount,
        taxAmount: nextTaxBreak.taxAmount,
        whtAmount: nextTaxBreak.whtAmount,
        totalAmount: nextGrossTotal,
        expenseDate: nextDate,
        notes: nextNotes,
        journalEntryId: nextJournalEntryId,
      },
    });

    await recordAuditDiffTx(tx, {
      userId: input.createdById,
      action: "UPDATE",
      entity: "OperatingExpense",
      entityId: existing.id,
      before: {
        date: existing.expenseDate,
        category: existing.category,
        totalAmount: existing.totalAmount,
        harvestName: existing.harvestName,
      },
      after: {
        date: updated.expenseDate,
        category: updated.category,
        totalAmount: updated.totalAmount,
        harvestName: updated.harvestName,
      },
    });

    return updated;
  });
}

export async function updateWorkerWageAtomic(input: {
  id: string;
  projectId?: string;
  subProjectId?: string | null;
  harvestName?: string;
  name?: string;
  dailyWage?: number;
  daysWorked?: number;
  creditAmount?: number;
  date?: string;
  notes?: string;
  expenseAccountId?: string | null;
  expenseAccountCode?: string | null;
  customAccount?: CustomAccountInput | null;
  createdById?: string;
}) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.workerWageEntry.findUnique({ where: { id: input.id } });
    if (!existing) throw new Error("WORKER_WAGE_NOT_FOUND");

    await assertCommercialPostingDateOpenTx(tx, existing.workDate);

    const nextProjectId = input.projectId?.trim() || existing.projectId;
    const nextSubProjectId =
      input.subProjectId !== undefined
        ? input.subProjectId
          ? input.subProjectId.trim()
          : null
        : existing.subProjectId;
    const nextHarvest = input.harvestName?.trim() || existing.harvestName;
    const nextCycle = await tx.harvestCycle.findFirst({
      where: { projectId: nextProjectId, name: nextHarvest },
    });

    const nextName = input.name?.trim() || existing.workerName;
    const nextDailyWage =
      input.dailyWage !== undefined ? Number(input.dailyWage) : toNum(existing.dailyWage);
    const nextDays =
      input.daysWorked !== undefined ? Number(input.daysWorked) : toNum(existing.daysWorked);
    const nextCredit =
      input.creditAmount !== undefined ? Number(input.creditAmount) : toNum(existing.creditAmount);
    const { totalWage: nextTotal, debitBalance: nextDebit } = computeWorkerWageTotals(
      nextDailyWage,
      nextDays,
      nextCredit
    );
    const nextDate = input.date?.trim() || existing.workDate;
    if (nextDate !== existing.workDate) {
      await assertCommercialPostingDateOpenTx(tx, nextDate);
    }
    const nextNotes = input.notes !== undefined ? input.notes.trim() : existing.notes;

    const worker = await ensureWorkerWithAccountTx(tx, {
      name: nextName,
      defaultDailyWage: nextDailyWage,
    });

    const financialChanged =
      Math.abs(nextTotal - toNum(existing.totalWage)) > 0.005 ||
      Math.abs(nextCredit - toNum(existing.creditAmount)) > 0.005 ||
      nextName !== existing.workerName ||
      nextProjectId !== existing.projectId ||
      nextSubProjectId !== existing.subProjectId ||
      nextCycle?.id !== existing.harvestCycleId ||
      nextDate !== existing.workDate;

    let nextJournalEntryId = existing.journalEntryId;
    if (financialChanged) {
      const linkedEntries = await tx.journalEntry.findMany({
        where: { sourceId: existing.id, status: { not: "VOIDED" }, isReversed: false },
        include: { lines: true },
      });
      for (const je of linkedEntries) {
        if (je.status === "PENDING_APPROVAL") {
          await tx.journalEntry.update({
            where: { id: je.id },
            data: { status: "VOIDED", documentStatus: "VOIDED" },
          });
        } else if (je.status === "POSTED") {
          await reverseJournalEntry({
            tx,
            journalEntryId: je.id,
            createdById: input.createdById,
            reason: `تعديل سجل أجر العامل (${existing.workerName})`,
            allowSubledgerReversal: true,
          });
        }
      }
      await syncTreasuryBalancesFromGlTx(tx);
      if (worker.accountId) {
        const newAccrual = await postWorkerWageJournalTx(tx, {
          wageEntryId: existing.id,
          workerName: worker.name,
          workerAccountId: worker.accountId,
          projectId: nextProjectId,
          subProjectId: nextSubProjectId,
          harvestCycleId: nextCycle?.id ?? null,
          totalWage: nextTotal,
          creditAmount: nextCredit,
          date: nextDate,
          expenseAccountId: input.expenseAccountId,
          expenseAccountCode: input.expenseAccountCode,
          customAccount: input.customAccount,
          createdById: input.createdById,
        });
        nextJournalEntryId = newAccrual?.id ?? null;
      }
    }

    const updated = await tx.workerWageEntry.update({
      where: { id: existing.id },
      data: {
        workerId: worker.id,
        workerName: worker.name,
        projectId: nextProjectId,
        subProjectId: nextSubProjectId,
        harvestCycleId: nextCycle?.id ?? null,
        harvestName: nextHarvest,
        dailyWage: nextDailyWage,
        daysWorked: nextDays,
        totalWage: nextTotal,
        creditAmount: nextCredit,
        debitBalance: nextDebit,
        workDate: nextDate,
        notes: nextNotes,
        journalEntryId: nextJournalEntryId,
      },
    });

    await recordAuditDiffTx(tx, {
      userId: input.createdById,
      action: "UPDATE",
      entity: "WorkerWageEntry",
      entityId: existing.id,
      before: {
        date: existing.workDate,
        workerName: existing.workerName,
        totalWage: existing.totalWage,
        creditAmount: existing.creditAmount,
      },
      after: {
        date: updated.workDate,
        workerName: updated.workerName,
        totalWage: updated.totalWage,
        creditAmount: updated.creditAmount,
      },
    });

    return updated;
  });
}

export async function updateSaleTransactionAtomic(input: {
  id: string;
  projectId?: string | null;
  subProjectId?: string | null;
  harvestName?: string;
  batch?: string;
  customer?: string;
  phone?: string;
  grade?: string;
  bundles?: number;
  price?: number;
  credit?: number;
  date?: string;
  voucherNo?: string;
  notes?: string;
  sequenceNumber?: string;
  dailyBatchLabel?: string;
  salesOfficerId?: string;
  salesOfficerTitle?: string;
  revenueAccountCode?: string;
  treasuryAccountId?: string;
  createdById?: string;
  allowNegativeStock?: boolean;
  actorRole?: string;
}) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.saleTransaction.findUnique({ where: { id: input.id } });
    if (!existing) throw new Error("SALE_NOT_FOUND");

    await assertCommercialPostingDateOpenTx(tx, existing.saleDate);

    const nextProjectId =
      input.projectId !== undefined
        ? (input.projectId ? input.projectId.trim() || null : null)
        : existing.projectId;
    const nextSubProjectId =
      input.subProjectId !== undefined
        ? input.subProjectId
          ? input.subProjectId.trim()
          : null
        : existing.subProjectId;
    const nextHarvest = input.harvestName?.trim() || existing.harvestName;
    const nextCycle = nextProjectId
      ? await tx.harvestCycle.findFirst({
        where: { projectId: nextProjectId, name: nextHarvest },
      })
      : null;

    const nextCustomerName = input.customer?.trim() || existing.customerName;
    const nextPhone = input.phone?.trim() || existing.customerPhone;
    const nextBundles =
      input.bundles !== undefined ? Math.max(0, Math.round(Number(input.bundles) || 0)) : existing.bundlesCount;
    const nextPrice = input.price !== undefined ? Number(input.price) : toNum(existing.unitPrice);
    const nextCredit = input.credit !== undefined ? Number(input.credit) : toNum(existing.creditPaid);
    const { totalAmount: nextTotal, debitReceivable: nextDebit } = computeSaleTotals(
      nextBundles,
      nextPrice,
      nextCredit
    );
    const nextDate = input.date?.trim() || existing.saleDate;
    if (nextDate !== existing.saleDate) {
      await assertCommercialPostingDateOpenTx(tx, nextDate);
    }
    const nextBatch = input.batch?.trim() || existing.saleBatchLabel;
    const nextGrade = input.grade?.trim() || existing.productGrade;
    const nextVoucherNo = input.voucherNo?.trim() || existing.receiptVoucherNo;
    const nextNotes = input.notes !== undefined ? input.notes.trim() : existing.notes;
    const nextSeqNo = input.sequenceNumber?.trim() || existing.sequenceNumber;
    const nextDailyLabel = input.dailyBatchLabel?.trim() || existing.dailyBatchLabel || nextBatch;
    const nextOfficerId = input.salesOfficerId?.trim() || existing.salesOfficerId;
    const nextOfficerTitle = input.salesOfficerTitle?.trim() || existing.salesOfficerTitle;
    const nextRevenueCode = input.revenueAccountCode?.trim() || existing.revenueAccountCode;
    const nextTreasuryId = input.treasuryAccountId?.trim() || existing.treasuryAccountId || "t1";

    if (nextBundles > 0 && nextProjectId) {
      const { validateHarvestStockForSaleTx } = await import("@/lib/harvestStockGuard");
      await validateHarvestStockForSaleTx(tx, {
        projectId: nextProjectId,
        subProjectId: nextSubProjectId,
        harvestName: nextHarvest,
        productGrade: nextGrade,
        requestedBundles: nextBundles,
        excludeSaleId: existing.id,
        allowNegativeStock: input.allowNegativeStock,
        actorRole: input.actorRole,
      });
    }

    const customer = await ensureCustomerWithAccountTx(tx, {
      name: nextCustomerName,
      phone: nextPhone,
    });

    const financialChanged =
      Math.abs(nextTotal - toNum(existing.totalAmount)) > 0.005 ||
      Math.abs(nextCredit - toNum(existing.creditPaid)) > 0.005 ||
      nextCustomerName !== existing.customerName ||
      nextProjectId !== existing.projectId ||
      nextSubProjectId !== existing.subProjectId ||
      nextCycle?.id !== existing.harvestCycleId ||
      nextDate !== existing.saleDate ||
      nextRevenueCode !== existing.revenueAccountCode ||
      nextTreasuryId !== (existing.treasuryAccountId || "t1");

    let nextJournalEntryId = existing.journalEntryId;
    if (financialChanged) {
      // 1) Locate linked SalesInvoice and its initial ReceiptVoucher(s), while preserving existing InstallmentVoucher rows
      const linkedInv =
        (existing.journalEntryId
          ? await tx.salesInvoice.findFirst({
            where: { journalEntryId: existing.journalEntryId, status: { not: "VOIDED" } },
            include: { items: true },
          })
          : null) ||
        (existing.sequenceNumber
          ? await tx.salesInvoice.findFirst({
            where: { sequenceNumber: existing.sequenceNumber, status: { not: "VOIDED" } },
            include: { items: true },
          })
          : null);

      const installments = await tx.installmentVoucher.findMany({
        where: { saleTransactionId: existing.id },
        select: { amountYER: true },
      });
      const installmentsTotal = installments.reduce((s, inst) => dAdd(s, toNum(inst.amountYER), 4), 0);

      if (linkedInv) {
        const linkedReceipts = await tx.receiptVoucher.findMany({
          where: {
            invoiceId: linkedInv.id,
            documentStatus: { not: "VOIDED" },
          },
        });
        for (const rcp of linkedReceipts) {
          if (rcp.journalEntryId) {
            const rcpJe = await tx.journalEntry.findUnique({
              where: { id: rcp.journalEntryId },
              select: { id: true, status: true, isReversed: true },
            });
            if (rcpJe && rcpJe.status === "PENDING_APPROVAL") {
              await tx.journalEntry.update({
                where: { id: rcpJe.id },
                data: { status: "VOIDED", documentStatus: "VOIDED" },
              });
              await tx.approvalRequest.updateMany({
                where: { targetType: "ReceiptVoucher", targetId: rcp.id, status: "PENDING" },
                data: { status: "REJECTED", reviewNotes: "تم الإلغاء تلقائياً بسبب تعديل عملية البيع" },
              });
            } else if (rcpJe && rcpJe.status === "POSTED" && !rcpJe.isReversed) {
              await reverseJournalEntry({
                tx,
                journalEntryId: rcpJe.id,
                createdById: input.createdById,
                reason: `تعديل عملية بيع - عكس سند القبض ${rcp.voucherNumber}`,
                allowSubledgerReversal: true,
              });
            }
          }
          await tx.receiptVoucher.update({
            where: { id: rcp.id },
            data: { documentStatus: "VOIDED" },
          });
        }

        if (linkedInv.cogsJournalEntryId) {
          const cogsJe = await tx.journalEntry.findUnique({
            where: { id: linkedInv.cogsJournalEntryId },
            select: { id: true, status: true, isReversed: true },
          });
          if (cogsJe && cogsJe.status === "POSTED" && !cogsJe.isReversed) {
            await reverseJournalEntry({
              tx,
              journalEntryId: cogsJe.id,
              createdById: input.createdById,
              reason: `تعديل عملية بيع - عكس تكلفة المبيعات ${linkedInv.invoiceNumber}`,
              allowSubledgerReversal: true,
            });
          }
        }

        await reverseSalesInvoiceStockTx(tx, {
          invoiceNumber: linkedInv.invoiceNumber,
          createdById: input.createdById,
          reason: `تعديل عملية بيع (${existing.customerName})`,
        });

        await tx.salesInvoice.update({
          where: { id: linkedInv.id },
          data: { status: "VOIDED", documentStatus: "VOIDED", balanceDue: 0 },
        });
      }

      if (existing.journalEntryId) {
        const oldJe = await tx.journalEntry.findUnique({
          where: { id: existing.journalEntryId },
          select: { id: true, status: true, isReversed: true },
        });
        if (oldJe && oldJe.status === "PENDING_APPROVAL") {
          await tx.journalEntry.update({
            where: { id: oldJe.id },
            data: { status: "VOIDED", documentStatus: "VOIDED" },
          });
          if (linkedInv) {
            await tx.approvalRequest.updateMany({
              where: { targetType: "SalesInvoice", targetId: linkedInv.id, status: "PENDING" },
              data: { status: "REJECTED", reviewNotes: "تم الإلغاء تلقائياً بسبب تعديل عملية البيع" },
            });
          }
        } else if (oldJe && oldJe.status === "POSTED" && !oldJe.isReversed) {
          await reverseJournalEntry({
            tx,
            journalEntryId: existing.journalEntryId,
            createdById: input.createdById,
            reason: `تعديل عملية بيع (${existing.customerName})`,
            allowSubledgerReversal: true,
          });
        }
      }

      if (nextTotal > 0) {
        const carriedTaxCodeId = linkedInv?.items?.[0]?.taxCodeId ?? null;
        const carriedItems =
          linkedInv && linkedInv.items.length > 0
            ? linkedInv.items.map((it) => ({
              itemId: it.itemId,
              warehouseId: it.warehouseId,
              taxCodeId: it.taxCodeId,
              description: it.description,
              unitId: it.unitId,
              quantity: toNum(it.quantity),
              unitPrice: toNum(it.unitPrice),
            }))
            : undefined;

        const invRes = await postSalesInvoice({
          tx,
          customerId: customer.id,
          projectId: nextProjectId,
          subProjectId: nextSubProjectId,
          harvestCycleId: nextCycle?.id ?? null,
          amount: nextTotal,
          currency: linkedInv?.currency || "YER",
          date: new Date(`${nextDate}T10:00:00Z`),
          notes: nextNotes || `${nextBatch} (${nextBundles} × ${nextPrice})`,
          sequenceNumber: nextSeqNo,
          dailyBatchLabel: nextDailyLabel,
          salesOfficerId: nextOfficerId,
          salesOfficerTitle: nextOfficerTitle,
          revenueAccountCode: nextRevenueCode,
          treasuryAccountId: nextTreasuryId,
          costCenterId: linkedInv?.costCenterId ?? null,
          taxCodeId: carriedTaxCodeId,
          items: carriedItems,
          createdById: input.createdById,
        });
        nextJournalEntryId = invRes.journalEntry.id;

        if (nextCredit > 0) {
          if (installmentsTotal > 0.005) {
            const appliedInst = Math.min(toNum(invRes.invoice.totalAmount), installmentsTotal);
            const nextDueAfterInst = Math.max(0, dSub(toNum(invRes.invoice.totalAmount), appliedInst, 4));
            await tx.salesInvoice.update({
              where: { id: invRes.invoice.id },
              data: {
                paidAmount: appliedInst,
                balanceDue: nextDueAfterInst,
                status: nextDueAfterInst <= 0.005 ? "PAID" : "PARTIALLY_PAID",
              },
            });
          }

          const initialReceiptDelta = round4(Math.max(0, dSub(nextCredit, installmentsTotal, 4)));
          if (initialReceiptDelta > 0.005) {
            await postCustomerReceipt({
              tx,
              customerId: customer.id,
              invoiceId: invRes.invoice.id,
              projectId: nextProjectId,
              subProjectId: nextSubProjectId,
              treasuryId: nextTreasuryId,
              amount: initialReceiptDelta,
              currency: linkedInv?.currency || "YER",
              date: new Date(`${nextDate}T10:05:00Z`),
              notes: `تحصيل معدل عند البيع (${nextVoucherNo})`,
              createdById: input.createdById,
            });
          }
        }
      } else {
        nextJournalEntryId = null;
      }

      await syncTreasuryBalancesFromGlTx(tx);
    }

    const updated = await tx.saleTransaction.update({
      where: { id: existing.id },
      data: {
        sequenceNumber: nextSeqNo,
        dailyBatchLabel: nextDailyLabel,
        salesOfficerId: nextOfficerId,
        salesOfficerTitle: nextOfficerTitle,
        revenueAccountCode: nextRevenueCode,
        treasuryAccountId: nextTreasuryId,
        projectId: nextProjectId,
        subProjectId: nextSubProjectId,
        harvestCycleId: nextCycle?.id ?? null,
        harvestName: nextHarvest,
        saleBatchLabel: nextBatch,
        customerId: customer.id,
        customerName: customer.name,
        customerPhone: customer.phone,
        productGrade: nextGrade,
        bundlesCount: nextBundles,
        unitPrice: nextPrice,
        totalAmount: nextTotal,
        creditPaid: nextCredit,
        debitReceivable: nextDebit,
        saleDate: nextDate,
        receiptVoucherNo: nextVoucherNo,
        notes: nextNotes,
        journalEntryId: nextJournalEntryId,
      },
    });

    await recordAuditDiffTx(tx, {
      userId: input.createdById,
      action: "UPDATE",
      entity: "SaleTransaction",
      entityId: existing.id,
      before: {
        date: existing.saleDate,
        customerName: existing.customerName,
        totalAmount: existing.totalAmount,
        creditPaid: existing.creditPaid,
      },
      after: {
        date: updated.saleDate,
        customerName: updated.customerName,
        totalAmount: updated.totalAmount,
        creditPaid: updated.creditPaid,
      },
    });

    return updated;
  });
}

/**
 * Applies unapplied Customer Deposit (213101) from a ReceiptVoucher to one or more SalesInvoices,
 * transferring from Liability (213101) -> AR Control (1121xx) with full Realized FX calculation.
 */
export async function applyCustomerDepositToInvoices(input: {
  receiptVoucherId: string;
  allocations: Array<{ invoiceId: string; amount: number }>;
  date?: Date | string;
  notes?: string;
  createdById?: string;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    const receipt = await tx.receiptVoucher.findUnique({
      where: { id: input.receiptVoucherId },
      include: { customer: true },
    });
    if (!receipt) throw new Error("RECEIPT_VOUCHER_NOT_FOUND");
    if (receipt.documentStatus === "VOIDED" || receipt.documentStatus === "PENDING_APPROVAL") {
      throw new Error(`RECEIPT_NOT_ELIGIBLE:${receipt.documentStatus}`);
    }
    const availableUnapplied = round4(toNum(receipt.unappliedAmount));
    const cleanAllocs = (input.allocations || []).filter((a) => a.invoiceId && toNum(a.amount) > 0);
    if (cleanAllocs.length === 0) throw new Error("NO_VALID_ALLOCATIONS");
    const applyTotal = round4(cleanAllocs.reduce((s, a) => dAdd(s, toNum(a.amount), 4), 0));
    if (applyTotal - availableUnapplied > 0.005) {
      throw new Error(
        `OVER_ALLOCATION: Requested settlement (${applyTotal}) exceeds unapplied deposit (${availableUnapplied}).`
      );
    }

    const applyDate = input.date ? new Date(input.date) : new Date();
    const rCurr = (receipt.currency || "YER").toUpperCase();
    const bookedDepositRate = toNum(receipt.exchangeRate) || 1;
    const spotRcpRate = rCurr === "YER" ? 1 : await getExchangeRateToYER(tx, rCurr, applyDate);
    const controlAccounts = await getControlAccountsTx(tx);
    const depositCode = receipt.unappliedAccountCode || controlAccounts.customerDepositsAccount || "213101";
    const sourceAccount =
      depositCode.startsWith("1121")
        ? await tx.account.findUniqueOrThrow({ where: { id: receipt.customer.accountId } })
        : await ensureStandardCoaAccountTx(tx, depositCode);

    const lines: JournalLineInput[] = [];
    let totalDepositBaseReleased = 0;
    let totalArBaseCredited = 0;
    const newAllocRecords: Array<{ invoiceId: string; amount: number; appliedAt: string; settledViaAdvance: boolean }> = [];

    for (const a of cleanAllocs) {
      const inv = await tx.salesInvoice.findUnique({ where: { id: a.invoiceId } });
      if (!inv || inv.customerId !== receipt.customerId || inv.status === "VOIDED" || inv.invoiceType === "CREDIT_NOTE") {
        throw new Error(`INVALID_ALLOCATION_INVOICE:${a.invoiceId}`);
      }
      const amtRcp = round4(toNum(a.amount));
      const invCurr = (inv.currency || "YER").toUpperCase();
      const invBookedRate = toNum(inv.exchangeRate) || 1;
      const invSpot = invCurr === rCurr ? spotRcpRate : await getExchangeRateToYER(tx, invCurr, applyDate);
      const depositBaseShare = round4(dMul(amtRcp, bookedDepositRate, 4));
      const settleBaseAtApplySpot = round4(dMul(amtRcp, spotRcpRate, 4));
      const amountInInvCurr = invCurr === rCurr ? amtRcp : round4(dDiv(settleBaseAtApplySpot, invSpot, 4));
      const openBal = toNum(inv.balanceDue);
      if (amountInInvCurr - openBal > 0.01) {
        throw new Error(`ALLOCATION_EXCEEDS_BALANCE_DUE:${inv.invoiceNumber}`);
      }

      const invBaseWiped = invCurr === "YER" ? amountInInvCurr : round4(dMul(amountInInvCurr, invBookedRate, 4));
      totalDepositBaseReleased = dAdd(totalDepositBaseReleased, depositBaseShare, 4);
      totalArBaseCredited = dAdd(totalArBaseCredited, invBaseWiped, 4);

      lines.push({
        accountId: sourceAccount.id,
        debit: amtRcp,
        baseDebit: depositBaseShare,
        currency: rCurr,
        exchangeRate: bookedDepositRate,
        memo: `تسوية دفعة مقدمة ${receipt.voucherNumber} على فاتورة ${inv.invoiceNumber}`,
        projectId: inv.projectId,
        subProjectId: inv.subProjectId,
        costCenterId: inv.costCenterId ?? receipt.customer.costCenterId ?? null,
      });
      lines.push({
        accountId: receipt.customer.accountId,
        credit: amountInInvCurr,
        baseCredit: invBaseWiped,
        currency: invCurr,
        exchangeRate: invBookedRate,
        memo: `تخفيض ذمة العميل ${receipt.customer.nameAr} من دفعة مقدمة ${receipt.voucherNumber}`,
        projectId: inv.projectId,
        subProjectId: inv.subProjectId,
        costCenterId: inv.costCenterId ?? receipt.customer.costCenterId ?? null,
      });

      const nextPaid = round4(dAdd(toNum(inv.paidAmount), amountInInvCurr, 4));
      const nextDue = Math.max(0, round4(dSub(toNum(inv.totalAmount), nextPaid, 4)));
      await tx.salesInvoice.update({
        where: { id: inv.id },
        data: {
          paidAmount: nextPaid,
          balanceDue: nextDue,
          status: nextDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
        },
      });
      newAllocRecords.push({
        invoiceId: inv.id,
        amount: amtRcp,
        appliedAt: applyDate.toISOString(),
        settledViaAdvance: true,
      });
    }

    const netFxDelta = round4(dSub(totalDepositBaseReleased, totalArBaseCredited, 4));
    if (netFxDelta > 0.005) {
      const fxGainAcc = await ensureStandardCoaAccountTx(tx, controlAccounts.realizedFxGainAccount || "421101");
      lines.push({
        accountId: fxGainAcc.id,
        credit: netFxDelta,
        currency: "YER",
        exchangeRate: 1,
        memo: `أرباح عملة محققة تسوية دفعة مقدمة ${receipt.voucherNumber}`,
      });
    } else if (netFxDelta < -0.005) {
      const fxLossAcc = await ensureStandardCoaAccountTx(tx, controlAccounts.realizedFxLossAccount || "532101");
      lines.push({
        accountId: fxLossAcc.id,
        debit: Math.abs(netFxDelta),
        currency: "YER",
        exchangeRate: 1,
        memo: `خسائر عملة محققة تسوية دفعة مقدمة ${receipt.voucherNumber}`,
      });
    }

    const je = await postJournalEntry({
      tx,
      date: applyDate,
      reference: `ADV-${receipt.voucherNumber}`,
      narrationAr: input.notes || `تسوية دفعة العميل المقدمة (${receipt.voucherNumber}) على فواتير المبيعات`,
      narrationEn: `Settle Customer Deposit ${receipt.voucherNumber} against AR invoices`,
      sourceType: "ADVANCE_SETTLEMENT",
      sourceId: receipt.id,
      createdById: input.createdById,
      skipApprovalCheck: true,
      lines,
    });

    let existingAllocs: Array<Record<string, unknown>> = [];
    try {
      const parsed = JSON.parse(receipt.allocationsJson || "[]");
      if (Array.isArray(parsed)) existingAllocs = parsed;
    } catch {
      existingAllocs = [];
    }
    const nextUnapplied = Math.max(0, round4(dSub(availableUnapplied, applyTotal, 4)));
    const updatedReceipt = await tx.receiptVoucher.update({
      where: { id: receipt.id },
      data: {
        unappliedAmount: nextUnapplied,
        allocationsJson: JSON.stringify([...existingAllocs, ...newAllocRecords]),
      },
      include: { customer: true },
    });

    return { receipt: updatedReceipt, journalEntry: je };
  });
}

/**
 * Applies unapplied Vendor Advance (114101) from a PaymentVoucher to one or more VendorBills,
 * transferring from AP Control (2111xx) -> Vendor Advances Asset (114101) with Realized FX if any.
 */
export async function applyVendorAdvanceToBills(input: {
  paymentVoucherId: string;
  allocations: Array<{ billId: string; amount: number }>;
  date?: Date | string;
  notes?: string;
  createdById?: string;
  tx?: Prisma.TransactionClient;
}) {
  return runAtomic(input.tx, async (tx) => {
    const payment = await tx.paymentVoucher.findUnique({
      where: { id: input.paymentVoucherId },
      include: { vendor: true },
    });
    if (!payment) throw new Error("PAYMENT_VOUCHER_NOT_FOUND");
    if (payment.documentStatus === "VOIDED" || payment.documentStatus === "PENDING_APPROVAL") {
      throw new Error(`PAYMENT_NOT_ELIGIBLE:${payment.documentStatus}`);
    }
    const availableUnapplied = round4(toNum(payment.unappliedAmount));
    const cleanAllocs = (input.allocations || []).filter((a) => a.billId && toNum(a.amount) > 0);
    if (cleanAllocs.length === 0) throw new Error("NO_VALID_ALLOCATIONS");
    const applyTotal = round4(cleanAllocs.reduce((s, a) => dAdd(s, toNum(a.amount), 4), 0));
    if (applyTotal - availableUnapplied > 0.005) {
      throw new Error(
        `OVER_ALLOCATION: Requested settlement (${applyTotal}) exceeds unapplied advance (${availableUnapplied}).`
      );
    }

    const applyDate = input.date ? new Date(input.date) : new Date();
    const pCurr = (payment.currency || "YER").toUpperCase();
    const bookedAdvRate = toNum(payment.exchangeRate) || 1;
    const spotPayRate = pCurr === "YER" ? 1 : await getExchangeRateToYER(tx, pCurr, applyDate);
    const controlAccounts = await getControlAccountsTx(tx);
    const advCode = payment.unappliedAccountCode || controlAccounts.vendorAdvancesAccount || "114101";
    const sourceAccount =
      advCode.startsWith("2111")
        ? await tx.account.findUniqueOrThrow({ where: { id: payment.vendor.accountId } })
        : await ensureStandardCoaAccountTx(tx, advCode);

    const lines: JournalLineInput[] = [];
    let totalApBaseDebited = 0;
    let totalAdvBaseCredited = 0;
    const newAllocRecords: Array<{ billId: string; amount: number; appliedAt: string; settledViaAdvance: boolean }> = [];

    for (const a of cleanAllocs) {
      const bill = await tx.vendorBill.findUnique({ where: { id: a.billId } });
      if (!bill || bill.vendorId !== payment.vendorId || bill.status === "VOIDED" || bill.billType === "CREDIT_NOTE") {
        throw new Error(`INVALID_ALLOCATION_BILL:${a.billId}`);
      }
      const amtPay = round4(toNum(a.amount));
      const bCurr = (bill.currency || "YER").toUpperCase();
      const billBookedRate = toNum(bill.exchangeRate) || 1;
      const bSpot = bCurr === pCurr ? spotPayRate : await getExchangeRateToYER(tx, bCurr, applyDate);
      const advBaseShare = round4(dMul(amtPay, bookedAdvRate, 4));
      const settleBaseAtApplySpot = round4(dMul(amtPay, spotPayRate, 4));
      const amountInBillCurr = bCurr === pCurr ? amtPay : round4(dDiv(settleBaseAtApplySpot, bSpot, 4));
      const openBal = toNum(bill.balanceDue);
      if (amountInBillCurr - openBal > 0.01) {
        throw new Error(`ALLOCATION_EXCEEDS_BALANCE_DUE:${bill.billNumber}`);
      }

      const billBaseWiped = bCurr === "YER" ? amountInBillCurr : round4(dMul(amountInBillCurr, billBookedRate, 4));
      totalApBaseDebited = dAdd(totalApBaseDebited, billBaseWiped, 4);
      totalAdvBaseCredited = dAdd(totalAdvBaseCredited, advBaseShare, 4);

      lines.push({
        accountId: payment.vendor.accountId,
        debit: amountInBillCurr,
        baseDebit: billBaseWiped,
        currency: bCurr,
        exchangeRate: billBookedRate,
        memo: `تسوية ذمة المورد ${payment.vendor.nameAr} من دفعة مقدمة ${payment.voucherNumber} (${bill.billNumber})`,
        projectId: bill.projectId,
        subProjectId: bill.subProjectId,
        costCenterId: bill.costCenterId ?? payment.vendor.costCenterId ?? null,
      });
      lines.push({
        accountId: sourceAccount.id,
        credit: amtPay,
        baseCredit: advBaseShare,
        currency: pCurr,
        exchangeRate: bookedAdvRate,
        memo: `إقفال سلفة مورد ${payment.voucherNumber} مقابل ${bill.billNumber}`,
        projectId: bill.projectId,
        subProjectId: bill.subProjectId,
        costCenterId: bill.costCenterId ?? payment.vendor.costCenterId ?? null,
      });

      const nextPaid = round4(dAdd(toNum(bill.paidAmount), amountInBillCurr, 4));
      const nextDue = Math.max(0, round4(dSub(toNum(bill.totalAmount), nextPaid, 4)));
      await tx.vendorBill.update({
        where: { id: bill.id },
        data: {
          paidAmount: nextPaid,
          balanceDue: nextDue,
          status: nextDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
        },
      });
      newAllocRecords.push({
        billId: bill.id,
        amount: amtPay,
        appliedAt: applyDate.toISOString(),
        settledViaAdvance: true,
      });
    }

    const netFxDelta = round4(dSub(totalApBaseDebited, totalAdvBaseCredited, 4));
    if (netFxDelta > 0.005) {
      const fxGainAcc = await ensureStandardCoaAccountTx(tx, controlAccounts.realizedFxGainAccount || "421101");
      lines.push({
        accountId: fxGainAcc.id,
        credit: netFxDelta,
        currency: "YER",
        exchangeRate: 1,
        memo: `أرباح عملة محققة تسوية سلفة مورد ${payment.voucherNumber}`,
      });
    } else if (netFxDelta < -0.005) {
      const fxLossAcc = await ensureStandardCoaAccountTx(tx, controlAccounts.realizedFxLossAccount || "532101");
      lines.push({
        accountId: fxLossAcc.id,
        debit: Math.abs(netFxDelta),
        currency: "YER",
        exchangeRate: 1,
        memo: `خسائر عملة محققة تسوية سلفة مورد ${payment.voucherNumber}`,
      });
    }

    const je = await postJournalEntry({
      tx,
      date: applyDate,
      reference: `ADV-${payment.voucherNumber}`,
      narrationAr: input.notes || `تسوية دفعة المورد المقدمة (${payment.voucherNumber}) على فواتير المشتريات`,
      narrationEn: `Settle Vendor Advance ${payment.voucherNumber} against AP bills`,
      sourceType: "ADVANCE_SETTLEMENT",
      sourceId: payment.id,
      createdById: input.createdById,
      skipApprovalCheck: true,
      lines,
    });

    let existingAllocs: Array<Record<string, unknown>> = [];
    try {
      const parsed = JSON.parse(payment.allocationsJson || "[]");
      if (Array.isArray(parsed)) existingAllocs = parsed;
    } catch {
      existingAllocs = [];
    }
    const nextUnapplied = Math.max(0, round4(dSub(availableUnapplied, applyTotal, 4)));
    const updatedPayment = await tx.paymentVoucher.update({
      where: { id: payment.id },
      data: {
        unappliedAmount: nextUnapplied,
        allocationsJson: JSON.stringify([...existingAllocs, ...newAllocRecords]),
      },
      include: { vendor: true },
    });

    return { payment: updatedPayment, journalEntry: je };
  });
}

