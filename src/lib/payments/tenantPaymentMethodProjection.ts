import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { WALKIN_CASH_GUEST_CODE } from "@/lib/sales/walkInCustomerPolicy";
import { round2Decimal } from "@/lib/decimalMath";

export const PAYMENT_METHODS_VISIBILITY_SETTING_ID = "payment_methods_visibility";
export const CLIENT_PAYMENT_DECLARATION_META_KIND = "CLIENT_PAYMENT_DECLARATION_V1";

export type PublicPaymentChannelType =
  | "CASH"
  | "BANK_TRANSFER"
  | "WALLET"
  | "QR"
  | "CREDIT_ELIGIBLE";

export const PUBLIC_PAYMENT_CHANNEL_LABELS_AR: Record<PublicPaymentChannelType, string> = {
  CASH: "نقداً",
  BANK_TRANSFER: "تحويل بنكي",
  WALLET: "محفظة إلكترونية",
  QR: "دفع برمز QR",
  CREDIT_ELIGIBLE: "آجل (على الحساب)",
};

export interface TenantPublicPaymentMethod {
  id: string;
  labelAr: string;
  labelEn: string;
  channelType: PublicPaymentChannelType;
  currencies: string[];
  instructions: string | null;
  accountOrWalletNumber: string | null;
  beneficiaryName: string | null;
  ibanOrBranch: string | null;
  qrImageUrl: string | null;
  requiresReference: boolean;
  showInKiosk: boolean;
  showInClientPortal: boolean;
}

export interface PaymentMethodVisibilityOverride {
  showInKiosk?: boolean;
  showInClientPortal?: boolean;
  requiresReference?: boolean;
  channelType?: PublicPaymentChannelType;
  instructions?: string | null;
}

export interface TenantPaymentMethodVisibilityConfig {
  cashEnabled: boolean;
  cashLabelAr: string;
  cashLabelEn: string;
  cashInstructions: string | null;
  cashShowInKiosk: boolean;
  cashShowInClientPortal: boolean;
  creditEnabled: boolean;
  creditLabelAr: string;
  creditLabelEn: string;
  creditInstructions: string | null;
  creditShowInKiosk: boolean;
  creditShowInClientPortal: boolean;
  channelOverrides: Record<string, PaymentMethodVisibilityOverride>;
}

export const DEFAULT_PAYMENT_METHOD_VISIBILITY_CONFIG: TenantPaymentMethodVisibilityConfig = {
  cashEnabled: true,
  cashLabelAr: "نقداً عند الكاشير",
  cashLabelEn: "Cash at Counter",
  cashInstructions: "يتم السداد نقداً مباشرة لدى الكاشير وإصدار سند القبض الرسمي.",
  cashShowInKiosk: true,
  cashShowInClientPortal: true,
  creditEnabled: true,
  creditLabelAr: "آجل (على الحساب)",
  creditLabelEn: "Credit (On Account)",
  creditInstructions: "متاح للعملاء المعتمدين ذوي الحد الائتماني النشط فقط بعد مطابقة الموظف.",
  creditShowInKiosk: true,
  creditShowInClientPortal: true,
  channelOverrides: {},
};

export interface ClientPaymentDeclarationMetadata {
  __kind: typeof CLIENT_PAYMENT_DECLARATION_META_KIND;
  status: "PENDING_STAFF_APPROVAL" | "APPROVED" | "REJECTED";
  paymentMethodId: string;
  paymentMethodLabelAr: string;
  paymentMethodLabelEn: string;
  channelType: PublicPaymentChannelType;
  amount: number | null;
  currency: string;
  transferReference: string;
  normalizedReference: string;
  note: string;
  invoiceId: string | null;
  invoiceNumber: string | null;
  idempotencyKey: string | null;
  clientDisplayName: string;
  clientPhone: string;
  declaredAt: string;
}

export interface ClientPaymentDeclarationView {
  id: string;
  declarationNumber: string;
  tenantSlug: string;
  status: "PENDING_STAFF_APPROVAL" | "APPROVED" | "REJECTED";
  statusLabelAr: string;
  paymentMethodId: string;
  paymentMethodLabelAr: string;
  paymentMethodLabelEn: string;
  channelType: PublicPaymentChannelType;
  channelTypeLabelAr: string;
  amount: number | null;
  currency: string;
  transferReference: string;
  note: string;
  invoiceId: string | null;
  invoiceNumber: string | null;
  declaredAt: string;
  createdAt: string;
}

function advisoryLockPair(scopeKey: string): { hi: number; lo: number } {
  const digest = crypto.createHash("sha256").update(scopeKey, "utf8").digest();
  return {
    hi: digest.readInt32BE(0),
    lo: digest.readInt32BE(4),
  };
}

function normalizeChannelType(raw: unknown): PublicPaymentChannelType | undefined {
  const s = String(raw || "").trim().toUpperCase();
  if (
    s === "CASH" ||
    s === "BANK_TRANSFER" ||
    s === "WALLET" ||
    s === "QR" ||
    s === "CREDIT_ELIGIBLE"
  ) {
    return s;
  }
  return undefined;
}

/**
 * Strips any accidental internal GL/COA code fragments (e.g. `111101`, `GL 111201`) from
 * fallback TreasuryAccount labels before projecting them to public/client surfaces.
 */
function sanitizePublicMethodLabel(raw: string, fallback: string): string {
  const cleaned = String(raw || "")
    .replace(/\bGL\s*[-:#]?\s*\d{4,10}\b/gi, "")
    .replace(/\(\s*\d{4,10}\s*\)/g, "")
    .replace(/\b111\d{3,6}\b/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/[-—–]\s*$/, "")
    .trim();
  return cleaned || fallback;
}

export function normalizePaymentMethodVisibilityConfig(
  raw: unknown
): TenantPaymentMethodVisibilityConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ...DEFAULT_PAYMENT_METHOD_VISIBILITY_CONFIG,
      channelOverrides: {},
    };
  }
  const obj = raw as Record<string, unknown>;
  const rawOverrides =
    obj.channelOverrides &&
    typeof obj.channelOverrides === "object" &&
    !Array.isArray(obj.channelOverrides)
      ? (obj.channelOverrides as Record<string, unknown>)
      : {};
  const channelOverrides: Record<string, PaymentMethodVisibilityOverride> = {};
  for (const [k, v] of Object.entries(rawOverrides)) {
    const key = String(k || "").trim();
    if (!key || !v || typeof v !== "object" || Array.isArray(v)) continue;
    const ov = v as Record<string, unknown>;
    const normalizedType = normalizeChannelType(ov.channelType);
    channelOverrides[key] = {
      ...(typeof ov.showInKiosk === "boolean" ? { showInKiosk: ov.showInKiosk } : {}),
      ...(typeof ov.showInClientPortal === "boolean"
        ? { showInClientPortal: ov.showInClientPortal }
        : {}),
      ...(typeof ov.requiresReference === "boolean"
        ? { requiresReference: ov.requiresReference }
        : {}),
      ...(normalizedType ? { channelType: normalizedType } : {}),
      ...(ov.instructions !== undefined
        ? {
            instructions:
              ov.instructions === null ? null : String(ov.instructions).trim() || null,
          }
        : {}),
    };
  }

  return {
    cashEnabled:
      typeof obj.cashEnabled === "boolean"
        ? obj.cashEnabled
        : DEFAULT_PAYMENT_METHOD_VISIBILITY_CONFIG.cashEnabled,
    cashLabelAr:
      typeof obj.cashLabelAr === "string" && obj.cashLabelAr.trim()
        ? obj.cashLabelAr.trim()
        : DEFAULT_PAYMENT_METHOD_VISIBILITY_CONFIG.cashLabelAr,
    cashLabelEn:
      typeof obj.cashLabelEn === "string" && obj.cashLabelEn.trim()
        ? obj.cashLabelEn.trim()
        : DEFAULT_PAYMENT_METHOD_VISIBILITY_CONFIG.cashLabelEn,
    cashInstructions:
      obj.cashInstructions === null
        ? null
        : typeof obj.cashInstructions === "string"
          ? obj.cashInstructions.trim() || null
          : DEFAULT_PAYMENT_METHOD_VISIBILITY_CONFIG.cashInstructions,
    cashShowInKiosk:
      typeof obj.cashShowInKiosk === "boolean"
        ? obj.cashShowInKiosk
        : DEFAULT_PAYMENT_METHOD_VISIBILITY_CONFIG.cashShowInKiosk,
    cashShowInClientPortal:
      typeof obj.cashShowInClientPortal === "boolean"
        ? obj.cashShowInClientPortal
        : DEFAULT_PAYMENT_METHOD_VISIBILITY_CONFIG.cashShowInClientPortal,
    creditEnabled:
      typeof obj.creditEnabled === "boolean"
        ? obj.creditEnabled
        : DEFAULT_PAYMENT_METHOD_VISIBILITY_CONFIG.creditEnabled,
    creditLabelAr:
      typeof obj.creditLabelAr === "string" && obj.creditLabelAr.trim()
        ? obj.creditLabelAr.trim()
        : DEFAULT_PAYMENT_METHOD_VISIBILITY_CONFIG.creditLabelAr,
    creditLabelEn:
      typeof obj.creditLabelEn === "string" && obj.creditLabelEn.trim()
        ? obj.creditLabelEn.trim()
        : DEFAULT_PAYMENT_METHOD_VISIBILITY_CONFIG.creditLabelEn,
    creditInstructions:
      obj.creditInstructions === null
        ? null
        : typeof obj.creditInstructions === "string"
          ? obj.creditInstructions.trim() || null
          : DEFAULT_PAYMENT_METHOD_VISIBILITY_CONFIG.creditInstructions,
    creditShowInKiosk:
      typeof obj.creditShowInKiosk === "boolean"
        ? obj.creditShowInKiosk
        : DEFAULT_PAYMENT_METHOD_VISIBILITY_CONFIG.creditShowInKiosk,
    creditShowInClientPortal:
      typeof obj.creditShowInClientPortal === "boolean"
        ? obj.creditShowInClientPortal
        : DEFAULT_PAYMENT_METHOD_VISIBILITY_CONFIG.creditShowInClientPortal,
    channelOverrides,
  };
}

export async function getTenantPaymentMethodVisibilityConfig(): Promise<TenantPaymentMethodVisibilityConfig> {
  try {
    const row = await prisma.tenantIntegrationSetting.findUnique({
      where: { id: PAYMENT_METHODS_VISIBILITY_SETTING_ID },
      select: { configJson: true },
    });
    if (!row?.configJson) {
      return normalizePaymentMethodVisibilityConfig(null);
    }
    return normalizePaymentMethodVisibilityConfig(JSON.parse(row.configJson));
  } catch {
    return normalizePaymentMethodVisibilityConfig(null);
  }
}

export async function saveTenantPaymentMethodVisibilityConfig(params: {
  tenantSlug: string;
  patch: Partial<TenantPaymentMethodVisibilityConfig>;
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}): Promise<TenantPaymentMethodVisibilityConfig> {
  const current = await getTenantPaymentMethodVisibilityConfig();
  const mergedOverrides: Record<string, PaymentMethodVisibilityOverride> = {
    ...current.channelOverrides,
  };
  if (params.patch.channelOverrides && typeof params.patch.channelOverrides === "object") {
    for (const [key, val] of Object.entries(params.patch.channelOverrides)) {
      const cleanKey = String(key || "").trim();
      if (!cleanKey || !val) continue;
      mergedOverrides[cleanKey] = {
        ...(mergedOverrides[cleanKey] || {}),
        ...val,
      };
    }
  }
  const merged = normalizePaymentMethodVisibilityConfig({
    ...current,
    ...params.patch,
    channelOverrides: mergedOverrides,
  });

  await prisma.$transaction(async (tx) => {
    await tx.tenantIntegrationSetting.upsert({
      where: { id: PAYMENT_METHODS_VISIBILITY_SETTING_ID },
      update: {
        provider: "PAYMENT_METHODS_VISIBILITY",
        configJson: JSON.stringify(merged),
        isActive: true,
        updatedById: params.actor.userId ?? null,
      },
      create: {
        id: PAYMENT_METHODS_VISIBILITY_SETTING_ID,
        provider: "PAYMENT_METHODS_VISIBILITY",
        configJson: JSON.stringify(merged),
        isActive: true,
        updatedById: params.actor.userId ?? null,
      },
    });

    await appendAuditLogTx(tx, {
      userId: params.actor.userId ?? null,
      userDisplay: params.actor.userDisplay,
      userRole: params.actor.userRole,
      actionType: "PAYMENT_METHODS_VISIBILITY_UPDATED",
      entityReference: PAYMENT_METHODS_VISIBILITY_SETTING_ID,
      details: `[tenant:${params.tenantSlug}] تحديث إعدادات ظهور وسائل الدفع (كشك/بوابة العملاء)`,
    });
  });

  return merged;
}

function mapTenantChannelToPublicType(params: {
  category: string;
  providerCode: string;
  qrImageUrl: string | null;
  overrideType?: PublicPaymentChannelType;
}): PublicPaymentChannelType {
  if (params.overrideType) return params.overrideType;
  const prov = String(params.providerCode || "").trim().toUpperCase();
  const cat = String(params.category || "").trim().toUpperCase();
  if (prov === "QR" || (Boolean(params.qrImageUrl) && cat !== "CASH_DEPOSIT")) {
    return "QR";
  }
  if (cat === "BANK") return "BANK_TRANSFER";
  if (cat === "WALLET") return "WALLET";
  if (cat === "CASH_DEPOSIT") return "CASH";
  return "WALLET";
}

function buildPublicTransferInstructions(parts: {
  explicitInstructions?: string | null;
  accountOrWalletNumber?: string | null;
  beneficiaryName?: string | null;
  ibanOrBranch?: string | null;
}): string | null {
  const segs: string[] = [];
  if (parts.accountOrWalletNumber && parts.accountOrWalletNumber.trim()) {
    segs.push(`رقم الحساب/المحفظة: ${parts.accountOrWalletNumber.trim()}`);
  }
  if (parts.beneficiaryName && parts.beneficiaryName.trim()) {
    segs.push(`المستفيد: ${parts.beneficiaryName.trim()}`);
  }
  if (parts.ibanOrBranch && parts.ibanOrBranch.trim()) {
    segs.push(`الفرع/IBAN: ${parts.ibanOrBranch.trim()}`);
  }
  if (parts.explicitInstructions && parts.explicitInstructions.trim()) {
    segs.push(parts.explicitInstructions.trim());
  }
  return segs.length > 0 ? segs.join(" • ") : null;
}

/**
 * Checks whether a Customer inside the tenant has active credit terms (`isActive`, not archived,
 * NOT the anonymous `WALKIN-CASH-GUEST` anchor, and `creditLimit > 0`).
 */
export async function isCustomerCreditEligibleTx(
  tx: Prisma.TransactionClient | typeof prisma,
  params: {
    tenantSlug: string;
    customerId: string | null | undefined;
  }
): Promise<{ eligible: boolean; creditLimit: number; customerCode: string | null }> {
  if (!params.customerId) {
    return { eligible: false, creditLimit: 0, customerCode: null };
  }
  const customer = await tx.customer.findFirst({
    where: {
      id: params.customerId,
      tenantSlug: params.tenantSlug,
      isActive: true,
      archivedAt: null,
    },
    select: { code: true, creditLimit: true },
  });
  if (!customer || customer.code === WALKIN_CASH_GUEST_CODE) {
    return { eligible: false, creditLimit: 0, customerCode: customer?.code ?? null };
  }
  const creditLimit = round2Decimal(Number(customer.creditLimit || 0));
  return {
    eligible: creditLimit > 0,
    creditLimit,
    customerCode: customer.code,
  };
}

/**
 * Projects a strictly safe, tenant-scoped list of active payment methods for Kiosk and Client Portal.
 * NEVER exposes TreasuryAccount balances, balanceYER, dailyLimit, dailyUsedAmount, GL/COA codes,
 * internal treasuryAccountId, gatewayCredentialsEnc, or cost/margin fields.
 */
export async function listTenantPublicPaymentMethods(params: {
  tenantSlug: string;
  surface: "KIOSK" | "CLIENT_PORTAL" | "ALL";
  customerCreditEligible?: boolean;
}): Promise<TenantPublicPaymentMethod[]> {
  const [visibility, channels, activeTreasuries] = await Promise.all([
    getTenantPaymentMethodVisibilityConfig(),
    prisma.tenantPaymentChannel
      .findMany({
        where: {
          tenantSlug: params.tenantSlug,
          isActive: true,
        },
        select: {
          id: true,
          category: true,
          providerCode: true,
          displayNameAr: true,
          displayNameEn: true,
          currency: true,
          accountOrWalletNumber: true,
          beneficiaryName: true,
          ibanOrBranch: true,
          qrImageUrl: true,
          instructionsAr: true,
          treasuryAccountId: true,
          displayOrder: true,
        },
        orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
      })
      .catch(() => []),
    prisma.treasuryAccount
      .findMany({
        where: {
          isActive: true,
          archivedAt: null,
        },
        // Strictly select ONLY safe public display/routing attributes — NEVER balance, balanceYER, accountId, or gatewayCredentialsEnc
        select: {
          id: true,
          code: true,
          nameAr: true,
          nameEn: true,
          type: true,
          providerNameAr: true,
          providerNameEn: true,
          accountHolderName: true,
          accountNumber: true,
          ibanOrSwift: true,
          branchOrAgent: true,
          currency: true,
          isDefaultReceipts: true,
        },
        orderBy: [{ isDefaultReceipts: "desc" }, { code: "asc" }],
      })
      .catch(() => []),
  ]);

  const methods: TenantPublicPaymentMethod[] = [];
  const coveredTreasuryIds = new Set<string>();
  const vaultCurrencies = new Set<string>();

  for (const t of activeTreasuries) {
    if (String(t.type || "").toUpperCase() === "VAULT") {
      vaultCurrencies.add(String(t.currency || "YER").toUpperCase());
    }
  }
  if (vaultCurrencies.size === 0) vaultCurrencies.add("YER");

  // 1) Canonical Cash at Counter method (safe default unless explicitly disabled)
  const cashOverride = visibility.channelOverrides["pm:cash"];
  if (visibility.cashEnabled) {
    const showInKiosk =
      cashOverride?.showInKiosk !== undefined
        ? cashOverride.showInKiosk
        : visibility.cashShowInKiosk;
    const showInClientPortal =
      cashOverride?.showInClientPortal !== undefined
        ? cashOverride.showInClientPortal
        : visibility.cashShowInClientPortal;
    methods.push({
      id: "pm:cash",
      labelAr: visibility.cashLabelAr,
      labelEn: visibility.cashLabelEn,
      channelType: "CASH",
      currencies: Array.from(vaultCurrencies),
      instructions:
        cashOverride?.instructions !== undefined
          ? cashOverride.instructions
          : visibility.cashInstructions,
      accountOrWalletNumber: null,
      beneficiaryName: null,
      ibanOrBranch: null,
      qrImageUrl: null,
      requiresReference:
        cashOverride?.requiresReference !== undefined ? cashOverride.requiresReference : false,
      showInKiosk,
      showInClientPortal,
    });
  }

  // 2) Active TenantPaymentChannel entries (explicitly configured bank/wallet/QR/cash-deposit channels)
  for (const ch of channels) {
    coveredTreasuryIds.add(ch.treasuryAccountId);
    const ov = visibility.channelOverrides[ch.id];
    const channelType = mapTenantChannelToPublicType({
      category: ch.category,
      providerCode: ch.providerCode,
      qrImageUrl: ch.qrImageUrl ?? null,
      overrideType: ov?.channelType,
    });
    const defaultRequiresRef =
      channelType === "BANK_TRANSFER" || channelType === "WALLET" || channelType === "QR";
    const instructions =
      ov?.instructions !== undefined
        ? ov.instructions
        : buildPublicTransferInstructions({
            explicitInstructions: ch.instructionsAr,
            accountOrWalletNumber: ch.accountOrWalletNumber,
            beneficiaryName: ch.beneficiaryName,
            ibanOrBranch: ch.ibanOrBranch,
          });
    methods.push({
      id: ch.id,
      labelAr: sanitizePublicMethodLabel(ch.displayNameAr, "قناة دفع إلكتروني"),
      labelEn: sanitizePublicMethodLabel(
        ch.displayNameEn || ch.displayNameAr,
        "Electronic Payment Channel"
      ),
      channelType,
      currencies: [String(ch.currency || "YER").toUpperCase()],
      instructions,
      accountOrWalletNumber: ch.accountOrWalletNumber?.trim() || null,
      beneficiaryName: ch.beneficiaryName?.trim() || null,
      ibanOrBranch: ch.ibanOrBranch?.trim() || null,
      qrImageUrl: ch.qrImageUrl ?? null,
      requiresReference:
        ov?.requiresReference !== undefined ? ov.requiresReference : defaultRequiresRef,
      showInKiosk: ov?.showInKiosk !== undefined ? ov.showInKiosk : true,
      showInClientPortal: ov?.showInClientPortal !== undefined ? ov.showInClientPortal : true,
    });
  }

  // 3) Safe projection of active BANK/WALLET TreasuryAccounts not already covered by a TenantPaymentChannel
  for (const tr of activeTreasuries) {
    const trType = String(tr.type || "").toUpperCase();
    if (trType !== "BANK" && trType !== "WALLET") continue;
    if (coveredTreasuryIds.has(tr.id)) continue;

    const methodId = `pm:tr:${String(tr.code || tr.id).trim().toLowerCase()}`;
    const ov = visibility.channelOverrides[methodId];
    const channelType: PublicPaymentChannelType =
      ov?.channelType || (trType === "BANK" ? "BANK_TRANSFER" : "WALLET");
    const labelAr = sanitizePublicMethodLabel(
      tr.providerNameAr || tr.nameAr,
      trType === "BANK" ? "تحويل بنكي" : "محفظة إلكترونية"
    );
    const labelEn = sanitizePublicMethodLabel(
      tr.providerNameEn || tr.nameEn || labelAr,
      trType === "BANK" ? "Bank Transfer" : "Digital Wallet"
    );
    const accountNum = tr.accountNumber?.trim() || null;
    const beneficiary = tr.accountHolderName?.trim() || null;
    const ibanOrBranch = [tr.branchOrAgent, tr.ibanOrSwift]
      .map((s) => String(s || "").trim())
      .filter(Boolean)
      .join(" — ") || null;

    const instructions =
      ov?.instructions !== undefined
        ? ov.instructions
        : buildPublicTransferInstructions({
            accountOrWalletNumber: accountNum,
            beneficiaryName: beneficiary,
            ibanOrBranch,
          });

    methods.push({
      id: methodId,
      labelAr,
      labelEn,
      channelType,
      currencies: [String(tr.currency || "YER").toUpperCase()],
      instructions,
      accountOrWalletNumber: accountNum,
      beneficiaryName: beneficiary,
      ibanOrBranch,
      qrImageUrl: null,
      requiresReference: ov?.requiresReference !== undefined ? ov.requiresReference : true,
      showInKiosk: ov?.showInKiosk !== undefined ? ov.showInKiosk : true,
      showInClientPortal: ov?.showInClientPortal !== undefined ? ov.showInClientPortal : true,
    });
  }

  // 4) Credit (`آجل`) option — strictly gated by credit eligibility in Client Portal and blocked for WALKIN-CASH-GUEST in Kiosk
  const creditOverride = visibility.channelOverrides["pm:credit"];
  if (visibility.creditEnabled) {
    const showInKiosk =
      creditOverride?.showInKiosk !== undefined
        ? creditOverride.showInKiosk
        : visibility.creditShowInKiosk;
    const showInClientPortal =
      creditOverride?.showInClientPortal !== undefined
        ? creditOverride.showInClientPortal
        : visibility.creditShowInClientPortal;
    methods.push({
      id: "pm:credit",
      labelAr: visibility.creditLabelAr,
      labelEn: visibility.creditLabelEn,
      channelType: "CREDIT_ELIGIBLE",
      currencies: Array.from(vaultCurrencies),
      instructions:
        creditOverride?.instructions !== undefined
          ? creditOverride.instructions
          : visibility.creditInstructions,
      accountOrWalletNumber: null,
      beneficiaryName: null,
      ibanOrBranch: null,
      qrImageUrl: null,
      requiresReference:
        creditOverride?.requiresReference !== undefined ? creditOverride.requiresReference : false,
      showInKiosk,
      showInClientPortal,
    });
  }

  if (params.surface === "ALL") {
    return methods;
  }
  if (params.surface === "KIOSK") {
    return methods.filter((m) => m.showInKiosk);
  }
  // CLIENT_PORTAL: include CREDIT_ELIGIBLE ONLY when authenticated Customer has active credit terms!
  return methods.filter((m) => {
    if (!m.showInClientPortal) return false;
    if (m.channelType === "CREDIT_ELIGIBLE" && !params.customerCreditEligible) {
      return false;
    }
    return true;
  });
}

/**
 * Staff-side ONLY resolver mapping a customer's `preferredPaymentMethodId` to an internal
 * active `treasuryAccountId` (never exposed to kiosk or client portal responses).
 */
export async function resolveInternalTreasuryForPaymentMethod(params: {
  tenantSlug: string;
  paymentMethodId: string | null | undefined;
}): Promise<string | null> {
  const id = String(params.paymentMethodId || "").trim();
  if (!id || id === "pm:credit") return null;

  if (id === "pm:cash") {
    const vault = await prisma.treasuryAccount
      .findFirst({
        where: { isActive: true, archivedAt: null, type: "VAULT" },
        orderBy: [{ isDefaultReceipts: "desc" }, { code: "asc" }],
        select: { id: true },
      })
      .catch(() => null);
    return vault?.id ?? null;
  }

  if (id.startsWith("pm:tr:")) {
    const codeKey = id.slice("pm:tr:".length).trim().toUpperCase();
    const tr = await prisma.treasuryAccount
      .findFirst({
        where: {
          isActive: true,
          archivedAt: null,
          OR: [{ code: codeKey }, { id: id.slice("pm:tr:".length) }],
        },
        select: { id: true },
      })
      .catch(() => null);
    return tr?.id ?? null;
  }

  const ch = await prisma.tenantPaymentChannel
    .findFirst({
      where: {
        id,
        tenantSlug: params.tenantSlug,
        isActive: true,
      },
      select: { treasuryAccountId: true },
    })
    .catch(() => null);
  return ch?.treasuryAccountId ?? null;
}

/**
 * Strips any internal treasury/GL fields from legacy channel payloads before returning to Client Portal.
 */
export function sanitizeChannelForClientPortal<
  T extends {
    id: string;
    tenantSlug: string;
    category: string;
    categoryLabelAr?: string;
    providerCode: string;
    displayNameAr: string;
    displayNameEn: string | null;
    currency: string;
    accountOrWalletNumber: string;
    beneficiaryName: string;
    ibanOrBranch: string | null;
    qrImageUrl: string | null;
    instructionsAr: string | null;
    displayOrder: number;
    isActive: boolean;
  },
>(channel: T) {
  return {
    id: channel.id,
    tenantSlug: channel.tenantSlug,
    category: channel.category,
    categoryLabelAr: channel.categoryLabelAr || channel.category,
    providerCode: channel.providerCode,
    displayNameAr: channel.displayNameAr,
    displayNameEn: channel.displayNameEn,
    currency: channel.currency,
    accountOrWalletNumber: channel.accountOrWalletNumber,
    beneficiaryName: channel.beneficiaryName,
    ibanOrBranch: channel.ibanOrBranch,
    qrImageUrl: channel.qrImageUrl,
    instructionsAr: channel.instructionsAr,
    displayOrder: channel.displayOrder,
    isActive: channel.isActive,
  };
}

// =============================================================================
// Client Portal Staff-Verified Payment Declarations (PENDING_STAFF_APPROVAL)
// Zero JournalEntry or TreasuryAccount mutations — strictly declaration-only!
// =============================================================================

function normalizeDeclarationReference(raw: unknown): string {
  return String(raw ?? "")
    .trim()
    .replace(/[\s\-_/]+/g, "")
    .toUpperCase();
}

export function parseClientPaymentDeclarationMeta(
  raw: string | null | undefined
): ClientPaymentDeclarationMetadata | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ClientPaymentDeclarationMetadata>;
    if (!parsed || typeof parsed !== "object" || parsed.__kind !== CLIENT_PAYMENT_DECLARATION_META_KIND) {
      return null;
    }
    const chType = normalizeChannelType(parsed.channelType) || "BANK_TRANSFER";
    return {
      __kind: CLIENT_PAYMENT_DECLARATION_META_KIND,
      status:
        parsed.status === "APPROVED" || parsed.status === "REJECTED"
          ? parsed.status
          : "PENDING_STAFF_APPROVAL",
      paymentMethodId: String(parsed.paymentMethodId || ""),
      paymentMethodLabelAr: String(parsed.paymentMethodLabelAr || ""),
      paymentMethodLabelEn: String(parsed.paymentMethodLabelEn || ""),
      channelType: chType,
      amount:
        parsed.amount !== null && parsed.amount !== undefined && Number.isFinite(Number(parsed.amount))
          ? round2Decimal(Number(parsed.amount))
          : null,
      currency: String(parsed.currency || "YER").toUpperCase(),
      transferReference: String(parsed.transferReference || ""),
      normalizedReference: String(parsed.normalizedReference || ""),
      note: String(parsed.note || ""),
      invoiceId: parsed.invoiceId ? String(parsed.invoiceId) : null,
      invoiceNumber: parsed.invoiceNumber ? String(parsed.invoiceNumber) : null,
      idempotencyKey: parsed.idempotencyKey ? String(parsed.idempotencyKey) : null,
      clientDisplayName: String(parsed.clientDisplayName || ""),
      clientPhone: String(parsed.clientPhone || ""),
      declaredAt: String(parsed.declaredAt || new Date().toISOString()),
    };
  } catch {
    return null;
  }
}

const DECLARATION_STATUS_LABEL_AR: Record<ClientPaymentDeclarationView["status"], string> = {
  PENDING_STAFF_APPROVAL: "بانتظار مراجعة واعتماد الموظف",
  APPROVED: "تمت المطابقة والاعتماد",
  REJECTED: "مرفوض",
};

function toDeclarationView(row: {
  id: string;
  requestNumber: string;
  tenantSlug: string;
  customDataJson: string;
  createdAt: Date;
}): ClientPaymentDeclarationView | null {
  const meta = parseClientPaymentDeclarationMeta(row.customDataJson);
  if (!meta) return null;
  return {
    id: row.id,
    declarationNumber: row.requestNumber,
    tenantSlug: row.tenantSlug,
    status: meta.status,
    statusLabelAr: DECLARATION_STATUS_LABEL_AR[meta.status],
    paymentMethodId: meta.paymentMethodId,
    paymentMethodLabelAr: meta.paymentMethodLabelAr,
    paymentMethodLabelEn: meta.paymentMethodLabelEn,
    channelType: meta.channelType,
    channelTypeLabelAr: PUBLIC_PAYMENT_CHANNEL_LABELS_AR[meta.channelType] || meta.channelType,
    amount: meta.amount,
    currency: meta.currency,
    transferReference: meta.transferReference,
    note: meta.note,
    invoiceId: meta.invoiceId,
    invoiceNumber: meta.invoiceNumber,
    declaredAt: meta.declaredAt,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listClientPortalPaymentDeclarations(params: {
  tenantSlug: string;
  clientAccountId: string;
}): Promise<ClientPaymentDeclarationView[]> {
  const rows = await prisma.clientGoodsRequest.findMany({
    where: {
      tenantSlug: params.tenantSlug,
      clientAccountId: params.clientAccountId,
      submissionType: "client_payment_declaration",
    },
    select: {
      id: true,
      requestNumber: true,
      tenantSlug: true,
      customDataJson: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  const out: ClientPaymentDeclarationView[] = [];
  for (const r of rows) {
    const view = toDeclarationView(r);
    if (view) out.push(view);
  }
  return out;
}

/**
 * Records a staff-verified client payment declaration (`PENDING_STAFF_APPROVAL`).
 * Strictly idempotent, logged to `ImmutableAuditLog`, and NEVER mutates `JournalEntry`
 * or `TreasuryAccount` balances.
 */
export async function submitClientPortalPaymentDeclaration(params: {
  tenantSlug: string;
  clientAccountId: string;
  customerId: string | null;
  clientDisplayName: string;
  clientPhone: string;
  paymentMethodId: string;
  transferReference?: string | null;
  amount?: number | null;
  currency?: string | null;
  note?: string | null;
  invoiceId?: string | null;
  idempotencyKey?: string | null;
}): Promise<{
  declaration: ClientPaymentDeclarationView;
  idempotentReplay: boolean;
}> {
  const paymentMethodId = String(params.paymentMethodId || "").trim();
  if (!paymentMethodId) {
    throw new Error("PAYMENT_METHOD_REQUIRED: يرجى اختيار وسيلة الدفع.");
  }

  const creditCheck = await isCustomerCreditEligibleTx(prisma, {
    tenantSlug: params.tenantSlug,
    customerId: params.customerId,
  });

  const allMethods = await listTenantPublicPaymentMethods({
    tenantSlug: params.tenantSlug,
    surface: "ALL",
    customerCreditEligible: creditCheck.eligible,
  });
  const matchedMethod = allMethods.find((m) => m.id === paymentMethodId);
  if (!matchedMethod || !matchedMethod.showInClientPortal) {
    throw new Error("INVALID_PAYMENT_METHOD: وسيلة الدفع المختارة غير متاحة في بوابة العملاء.");
  }
  if (matchedMethod.channelType === "CREDIT_ELIGIBLE" && !creditCheck.eligible) {
    throw new Error(
      "CREDIT_NOT_ELIGIBLE: خيار الآجل غير متاح لحسابك حالياً (يتطلب حد ائتماني نشط ومعتمد من الإدارة)."
    );
  }

  const transferReference = String(params.transferReference || "").trim().slice(0, 120);
  const normalizedReference = normalizeDeclarationReference(transferReference);
  if (matchedMethod.requiresReference && normalizedReference.length < 3) {
    throw new Error(
      "PAYMENT_REFERENCE_REQUIRED: يرجى إدخال رقم الحوالة أو المرجع (3 أحرف أو أرقام على الأقل) لوسيلة الدفع المختارة."
    );
  }

  const note = String(params.note || "").trim().slice(0, 500);
  const amount =
    params.amount !== undefined &&
    params.amount !== null &&
    Number.isFinite(Number(params.amount)) &&
    Number(params.amount) > 0
      ? round2Decimal(Number(params.amount))
      : null;
  const currency = String(params.currency || matchedMethod.currencies[0] || "YER")
    .trim()
    .toUpperCase();
  const cleanIdemKey = params.idempotencyKey ? String(params.idempotencyKey).trim().slice(0, 128) : null;

  return prisma.$transaction(async (tx) => {
    // Advisory lock per client + method + idempotency/reference to guarantee zero race duplicates
    const dedupeScope = cleanIdemKey
      ? `client-pay-decl-idem:${params.tenantSlug}:${params.clientAccountId}:${cleanIdemKey}`
      : `client-pay-decl-ref:${params.tenantSlug}:${params.clientAccountId}:${paymentMethodId}:${normalizedReference || "NOREF"}:${params.invoiceId || "NOINV"}`;
    const lock = advisoryLockPair(dedupeScope);
    await tx
      .$executeRaw`SELECT pg_advisory_xact_lock(${lock.hi}::int4, ${lock.lo}::int4)`
      .catch(() => null);

    // Optional invoice ownership validation
    let validInvoiceId: string | null = null;
    let validInvoiceNumber: string | null = null;
    if (params.invoiceId && params.invoiceId.trim()) {
      if (!params.customerId) {
        throw new Error("INVOICE_NOT_OWNED: الفاتورة المحددة غير مرتبطة بحسابك.");
      }
      const inv = await tx.salesInvoice.findFirst({
        where: {
          id: params.invoiceId.trim(),
          tenantSlug: params.tenantSlug,
          customerId: params.customerId,
          status: { notIn: ["VOIDED", "DRAFT"] },
        },
        select: { id: true, invoiceNumber: true },
      });
      if (!inv) {
        throw new Error("INVOICE_NOT_OWNED: الفاتورة المحددة غير موجودة أو لا تخص حسابك.");
      }
      validInvoiceId = inv.id;
      validInvoiceNumber = inv.invoiceNumber;
    }

    // Strict idempotency replay check: matching idempotencyKey OR identical (client, method, reference, invoice)
    const existingRows = await tx.clientGoodsRequest.findMany({
      where: {
        tenantSlug: params.tenantSlug,
        clientAccountId: params.clientAccountId,
        submissionType: "client_payment_declaration",
      },
      select: {
        id: true,
        requestNumber: true,
        tenantSlug: true,
        customDataJson: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });

    for (const row of existingRows) {
      const m = parseClientPaymentDeclarationMeta(row.customDataJson);
      if (!m) continue;
      const idemMatch = Boolean(cleanIdemKey && m.idempotencyKey && m.idempotencyKey === cleanIdemKey);
      const refMatch = Boolean(
        normalizedReference &&
          m.paymentMethodId === paymentMethodId &&
          m.normalizedReference === normalizedReference &&
          (m.invoiceId || null) === (validInvoiceId || null)
      );
      if (idemMatch || refMatch) {
        const view = toDeclarationView(row);
        if (view) {
          return { declaration: view, idempotentReplay: true };
        }
      }
    }

    const now = new Date();
    const declarationNumber = `PDEC-${now
      .toISOString()
      .slice(0, 10)
      .replace(/-/g, "")}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

    const meta: ClientPaymentDeclarationMetadata = {
      __kind: CLIENT_PAYMENT_DECLARATION_META_KIND,
      status: "PENDING_STAFF_APPROVAL",
      paymentMethodId: matchedMethod.id,
      paymentMethodLabelAr: matchedMethod.labelAr,
      paymentMethodLabelEn: matchedMethod.labelEn,
      channelType: matchedMethod.channelType,
      amount,
      currency,
      transferReference,
      normalizedReference,
      note,
      invoiceId: validInvoiceId,
      invoiceNumber: validInvoiceNumber,
      idempotencyKey: cleanIdemKey,
      clientDisplayName: params.clientDisplayName,
      clientPhone: params.clientPhone,
      declaredAt: now.toISOString(),
    };

    const created = await tx.clientGoodsRequest.create({
      data: {
        tenantSlug: params.tenantSlug,
        requestNumber: declarationNumber,
        clientAccountId: params.clientAccountId,
        customerId: params.customerId,
        status: "PENDING_REVIEW",
        pickupType: "BRANCH",
        pickupLocation: "بوابة العملاء — إشعار تفضيل/مرجع سداد",
        pickupNotes: note || null,
        customDataJson: JSON.stringify(meta),
        sectorType: "COMMERCIAL",
        submissionType: "client_payment_declaration",
        fulfillmentPreference: "branch_pickup",
        lifecycleStatus: "submitted",
        totalEstimated: amount ?? 0,
        totalConfirmed: 0,
        linkedInvoiceId: validInvoiceId,
        currency,
        submittedAt: now,
      },
      select: {
        id: true,
        requestNumber: true,
        tenantSlug: true,
        customDataJson: true,
        createdAt: true,
      },
    });

    await appendAuditLogTx(tx, {
      userId: null,
      userRole: "CLIENT_PORTAL",
      userDisplay: params.clientDisplayName || "عميل البوابة",
      actionType: "CLIENT_PAYMENT_DECLARATION_SUBMITTED",
      entityReference: declarationNumber,
      details: `[tenant:${params.tenantSlug}] تصريح تفضيل/مرجع سداد من بوابة العميل (${declarationNumber}) — الحالة: PENDING_STAFF_APPROVAL | الوسيلة: ${matchedMethod.labelAr} (${matchedMethod.channelType})${transferReference ? ` | المرجع: ${transferReference}` : ""}${amount ? ` | المبلغ: ${amount} ${currency}` : ""}${validInvoiceNumber ? ` | الفاتورة: ${validInvoiceNumber}` : ""} — بدون ترحيل قيد أو تعديل خزينة`,
    });

    return {
      declaration: toDeclarationView(created)!,
      idempotentReplay: false,
    };
  });
}
