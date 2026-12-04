import type { SuperadminLicensePlan } from "@/lib/licensing/superadminLicenseService";

export type SubscriptionPlanId = "starter" | "pro" | "enterprise";
export type BillingCurrency = "YER" | "USD" | "SAR";
export const BILLING_CURRENCIES: readonly BillingCurrency[] = ["YER", "USD", "SAR"];

export type PriceMap = Record<BillingCurrency, number>;

export interface SubscriptionPlanDef {
  id: SubscriptionPlanId;
  nameAr: string;
  nameEn: string;
  /** Annual price per currency (admin-editable). */
  prices: PriceMap;
  validityDays: number;
  users: number;
  branches: number;
  active: boolean;
}

/** Units of each currency per 1 USD (admin-editable). */
export type RatesPerUsd = Record<BillingCurrency, number>;

export type PaymentMethodKey = "CARD_GATEWAY" | "BANK_TRANSFER" | "WALLET_TRANSFER";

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
  { id: "starter", nameAr: "الأساسية", nameEn: "Starter", prices: { USD: 240, SAR: 900, YER: 130000 }, validityDays: 365, users: 2, branches: 1, active: true },
  { id: "pro", nameAr: "الاحترافية", nameEn: "Professional", prices: { USD: 580, SAR: 2175, YER: 315000 }, validityDays: 365, users: 5, branches: 2, active: true },
  { id: "enterprise", nameAr: "المؤسسية", nameEn: "Enterprise", prices: { USD: 1150, SAR: 4310, YER: 625000 }, validityDays: 365, users: 7, branches: 3, active: true },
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

export function toLicensePlan(id: SubscriptionPlanId): SuperadminLicensePlan {
  return id as SuperadminLicensePlan;
}
