import type { SuperadminLicensePlan } from "@/lib/licensing/superadminLicenseService";

export type RegistrationMode = "trial_30d" | "paid_permanent";
export type SubscriptionPlanId = "starter" | "pro" | "enterprise";
export type BillingCurrency = "YER" | "USD" | "SAR";
export const BILLING_CURRENCIES: readonly BillingCurrency[] = ["YER", "USD", "SAR"];

export type PriceMap = Record<BillingCurrency, number>;

export type BillingCycle = "MONTHLY" | "ANNUAL";
export const BILLING_CYCLES: readonly BillingCycle[] = ["MONTHLY", "ANNUAL"];
export const MONTHLY_VALIDITY_DAYS = 30;
export const ANNUAL_VALIDITY_DAYS = 365;

export function normalizeBillingCycle(v: unknown, fallback: BillingCycle = "ANNUAL"): BillingCycle {
  const up = String(v || "").trim().toUpperCase();
  if (up === "MONTHLY") return "MONTHLY";
  if (up === "ANNUAL" || up === "YEARLY") return "ANNUAL";
  return fallback;
}

export interface SubscriptionPlanDef {
  id: SubscriptionPlanId;
  nameAr: string;
  nameEn: string;
  /** Annual price per currency (admin-editable). */
  prices: PriceMap;
  /** Monthly price per currency (admin-editable). */
  monthlyPrices: PriceMap;
  /** License validity for the annual cycle (days). */
  validityDays: number;
  /** License validity for the monthly cycle (days, default 30). */
  monthlyValidityDays: number;
  users: number;
  branches: number;
  active: boolean;
}

/** Units of each currency per 1 USD (admin-editable). */
export type RatesPerUsd = Record<BillingCurrency, number>;

export type PaymentMethodKey = "CARD_GATEWAY" | "BANK_TRANSFER" | "WALLET_TRANSFER";

export function resolvePaymentMethodAlias(
  raw: unknown
): { engineId: PaymentMethodKey; rawMethod: string } | null {
  const cleaned = String(raw || "").trim().toLowerCase();
  if (!cleaned) return null;
  if (cleaned === "card_gateway" || cleaned === "card") {
    return { engineId: "CARD_GATEWAY", rawMethod: "card_gateway" };
  }
  if (cleaned === "bank_transfer") {
    return { engineId: "BANK_TRANSFER", rawMethod: "bank_transfer" };
  }
  if (cleaned === "wallet_transfer") {
    return { engineId: "WALLET_TRANSFER", rawMethod: "wallet_transfer" };
  }
  if (cleaned === "kuraimi") {
    return { engineId: "WALLET_TRANSFER", rawMethod: "kuraimi" };
  }
  if (cleaned === "cash") {
    return { engineId: "BANK_TRANSFER", rawMethod: "cash" };
  }
  return null;
}

export interface PaymentMethodConfig {
  id: PaymentMethodKey;
  kind: "gateway" | "manual";
  labelAr: string;
  labelEn: string;
  enabled: boolean;
  currencies: BillingCurrency[];
  instructionsAr: string;
  instructionsEn: string;
  /** Bank / wallet accounts shown to payers (admin-editable). */
  accounts: { label: string; details: string }[];
}

export interface PricingConfig {
  version: 1;
  updatedAt: string;
  updatedBy: string;
  rates: RatesPerUsd;
  plans: SubscriptionPlanDef[];
  methods: PaymentMethodConfig[];
}

export const DEFAULT_RATES: RatesPerUsd = { USD: 1, SAR: 3.75, YER: 540 };

export const DEFAULT_PLANS: SubscriptionPlanDef[] = [
  { id: "starter", nameAr: "الأساسية", nameEn: "Starter", prices: { USD: 240, SAR: 900, YER: 130000 }, monthlyPrices: { USD: 24, SAR: 90, YER: 13000 }, validityDays: 365, monthlyValidityDays: 30, users: 2, branches: 1, active: true },
  { id: "pro", nameAr: "الاحترافية", nameEn: "Professional", prices: { USD: 580, SAR: 2175, YER: 315000 }, monthlyPrices: { USD: 58, SAR: 218, YER: 31500 }, validityDays: 365, monthlyValidityDays: 30, users: 5, branches: 2, active: true },
  { id: "enterprise", nameAr: "المؤسسية", nameEn: "Enterprise", prices: { USD: 1150, SAR: 4310, YER: 625000 }, monthlyPrices: { USD: 115, SAR: 431, YER: 62500 }, validityDays: 365, monthlyValidityDays: 30, users: 7, branches: 3, active: true },
];

export const DEFAULT_METHODS: PaymentMethodConfig[] = [
  {
    id: "CARD_GATEWAY",
    kind: "gateway",
    labelAr: "بطاقة ائتمان / خصم (Visa و Mastercard)",
    labelEn: "Credit / debit card (Visa & Mastercard)",
    enabled: true,
    currencies: ["USD", "SAR", "YER"],
    instructionsAr: "ستُحوَّل إلى صفحة الدفع الآمنة لإتمام الدفع بالبطاقة.",
    instructionsEn: "You will be redirected to the secure checkout to pay by card.",
    accounts: [],
  },
  {
    id: "BANK_TRANSFER",
    kind: "manual",
    labelAr: "تحويل بنكي",
    labelEn: "Bank transfer",
    enabled: true,
    currencies: ["YER", "USD", "SAR"],
    instructionsAr: "حوّل المبلغ إلى الحساب البنكي المعتمد ثم أرسل رقم المرجع للتحقق.",
    instructionsEn: "Transfer the amount to the approved bank account, then submit the reference for verification.",
    accounts: [],
  },
  {
    id: "WALLET_TRANSFER",
    kind: "manual",
    labelAr: "محفظة إلكترونية",
    labelEn: "E-wallet",
    enabled: true,
    currencies: ["YER", "USD", "SAR"],
    instructionsAr: "حوّل المبلغ إلى المحفظة المعتمدة ثم أرسل رقم العملية للتحقق.",
    instructionsEn: "Send the amount to the approved wallet, then submit the transaction number for verification.",
    accounts: [],
  },
];

export function isBillingCurrency(v: unknown): v is BillingCurrency {
  return typeof v === "string" && (BILLING_CURRENCIES as readonly string[]).includes(v.toUpperCase());
}

export function normalizeCurrency(v: unknown, fallback: BillingCurrency = "USD"): BillingCurrency {
  const up = String(v || "").trim().toUpperCase();
  return isBillingCurrency(up) ? (up as BillingCurrency) : fallback;
}

export function roundForCurrency(amount: number, currency: BillingCurrency): number {
  return currency === "YER" ? Math.round(amount) : Math.round(amount * 100) / 100;
}

/** Converts between billing currencies using units-per-USD rates. */
export function convertAmount(
  amount: number,
  from: BillingCurrency,
  to: BillingCurrency,
  rates: RatesPerUsd
): number {
  if (from === to) return roundForCurrency(amount, to);
  return roundForCurrency((amount / rates[from]) * rates[to], to);
}

/** Price and validity for a plan in a given currency and billing cycle. */
export function planPriceFor(
  plan: SubscriptionPlanDef,
  cycle: BillingCycle,
  currency: BillingCurrency
): { amount: number; validityDays: number } {
  return cycle === "MONTHLY"
    ? { amount: plan.monthlyPrices[currency], validityDays: plan.monthlyValidityDays }
    : { amount: plan.prices[currency], validityDays: plan.validityDays };
}

export function toLicensePlan(id: SubscriptionPlanId): SuperadminLicensePlan {
  return id as SuperadminLicensePlan;
}
