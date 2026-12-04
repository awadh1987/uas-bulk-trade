import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  BILLING_CURRENCIES,
  DEFAULT_METHODS,
  DEFAULT_PLANS,
  DEFAULT_RATES,
  type BillingCurrency,
  type PaymentMethodConfig,
  type PricingConfig,
  type SubscriptionPlanDef,
  type SubscriptionPlanId,
} from "./subscriptionPlans";

export class PricingValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PricingValidationError";
  }
}

function billingDir(): string {
  const override = (process.env.TRADING_YE_BILLING_DIR || "").trim();
  const dir = override
    ? path.resolve(/*turbopackIgnore: true*/ override)
    : path.join(/*turbopackIgnore: true*/ (process.env.UAS_DATA_DIR || "").trim() || path.join(process.cwd(), "data"), "billing");
  fs.mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true, mode: 0o700 });
  return dir;
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

export function defaultPricingConfig(): PricingConfig {
  return {
    version: 1,
    updatedAt: new Date(0).toISOString(),
    updatedBy: "system-default",
    rates: clone(DEFAULT_RATES),
    plans: clone(DEFAULT_PLANS),
    methods: clone(DEFAULT_METHODS),
  };
}

/** Loads admin-edited pricing, falling back to defaults on missing/corrupt files. */
export function getPricingConfig(): PricingConfig {
  try {
    const raw = fs.readFileSync(/*turbopackIgnore: true*/ path.join(billingDir(), "pricing.json"), "utf8");
    return validatePricingConfig(JSON.parse(raw) as PricingConfig, "system-load");
  } catch {
    return defaultPricingConfig();
  }
}

const money = (v: unknown): number => Number(v);

/** Validates and normalizes a full pricing config. Throws PricingValidationError. */
export function validatePricingConfig(input: PricingConfig, updatedBy: string): PricingConfig {
  if (!input || typeof input !== "object") throw new PricingValidationError("Invalid pricing payload");

  const rates = {} as Record<BillingCurrency, number>;
  for (const c of BILLING_CURRENCIES) {
    const r = money(input.rates?.[c]);
    if (!Number.isFinite(r) || r <= 0 || r > 1_000_000) {
      throw new PricingValidationError(`Exchange rate for ${c} must be a positive number`);
    }
    rates[c] = r;
  }
  if (rates.USD !== 1) throw new PricingValidationError("USD rate must be 1 (rates are units per 1 USD)");

  if (!Array.isArray(input.plans) || input.plans.length !== DEFAULT_PLANS.length) {
    throw new PricingValidationError("All plans (starter, pro, enterprise) are required");
  }
  const plans: SubscriptionPlanDef[] = DEFAULT_PLANS.map((def) => {
    const p = input.plans.find((x) => x.id === def.id);
    if (!p) throw new PricingValidationError(`Plan ${def.id} is missing`);
    const readPrices = (src: Partial<Record<BillingCurrency, number>> | undefined, label: string, fallback: Record<BillingCurrency, number>) => {
      const out = {} as Record<BillingCurrency, number>;
      for (const c of BILLING_CURRENCIES) {
        // Legacy pricing.json files (before monthly billing) have no monthlyPrices: use defaults.
        const raw = src === undefined ? fallback[c] : src[c];
        const v = money(raw);
        if (!Number.isFinite(v) || v <= 0 || v > 1_000_000_000) {
          throw new PricingValidationError(`${label} price for ${def.id}/${c} must be a positive number`);
        }
        out[c] = c === "YER" ? Math.round(v) : Math.round(v * 100) / 100;
      }
      return out;
    };
    const prices = readPrices(p.prices, "Annual", def.prices);
    const monthlyPrices = readPrices(p.monthlyPrices, "Monthly", def.monthlyPrices);
    const int = (v: unknown, min: number, max: number, label: string) => {
      const n = Math.round(Number(v));
      if (!Number.isFinite(n) || n < min || n > max) {
        throw new PricingValidationError(`${label} for ${def.id} must be ${min}..${max}`);
      }
      return n;
    };
    const nameAr = String(p.nameAr || "").trim().slice(0, 60);
    const nameEn = String(p.nameEn || "").trim().slice(0, 60);
    if (!nameAr || !nameEn) throw new PricingValidationError(`Plan ${def.id} names are required`);
    return {
      id: def.id as SubscriptionPlanId,
      nameAr,
      nameEn,
      prices,
      monthlyPrices,
      validityDays: int(p.validityDays, 1, 3650, "Validity days"),
      monthlyValidityDays: int(p.monthlyValidityDays ?? def.monthlyValidityDays, 1, 365, "Monthly validity days"),
      users: int(p.users, 1, 10000, "Users"),
      branches: int(p.branches, 1, 1000, "Branches"),
      active: p.active !== false,
    };
  });
  if (!plans.some((p) => p.active)) throw new PricingValidationError("At least one plan must be active");

  if (!Array.isArray(input.methods)) throw new PricingValidationError("Payment methods are required");
  const methods: PaymentMethodConfig[] = DEFAULT_METHODS.map((def) => {
    const m = input.methods.find((x) => x.id === def.id);
    if (!m) throw new PricingValidationError(`Payment method ${def.id} is missing`);
    const currencies = Array.from(
      new Set((m.currencies || []).map((c) => String(c).toUpperCase()))
    ).filter((c): c is BillingCurrency => (BILLING_CURRENCIES as readonly string[]).includes(c));
    if (m.enabled !== false && currencies.length === 0) {
      throw new PricingValidationError(`Method ${def.id} needs at least one currency`);
    }
    const accounts = (Array.isArray(m.accounts) ? m.accounts : []).slice(0, 10).map((a) => ({
      label: String(a?.label || "").trim().slice(0, 80),
      details: String(a?.details || "").trim().slice(0, 300),
    })).filter((a) => a.label || a.details);
    return {
      ...def,
      labelAr: String(m.labelAr || def.labelAr).trim().slice(0, 100),
      labelEn: String(m.labelEn || def.labelEn).trim().slice(0, 100),
      enabled: m.enabled !== false,
      currencies,
      instructionsAr: String(m.instructionsAr ?? "").trim().slice(0, 800),
      instructionsEn: String(m.instructionsEn ?? "").trim().slice(0, 800),
      accounts,
    };
  });
  if (!methods.some((m) => m.enabled)) throw new PricingValidationError("At least one payment method must be enabled");

  return { version: 1, updatedAt: new Date().toISOString(), updatedBy, rates, plans, methods };
}

/** Validates then atomically persists pricing; returns previous and next configs for auditing. */
export function savePricingConfig(
  input: PricingConfig,
  updatedBy: string
): { previous: PricingConfig; next: PricingConfig } {
  const previous = getPricingConfig();
  const next = validatePricingConfig(input, updatedBy);
  const file = path.join(billingDir(), "pricing.json");
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(/*turbopackIgnore: true*/ tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(/*turbopackIgnore: true*/ tmp, /*turbopackIgnore: true*/ file);
  return { previous, next };
}

/** Human-readable diff summary for audit entries (no secrets involved). */
export function summarizePricingChange(prev: PricingConfig, next: PricingConfig): string {
  const parts: string[] = [];
  for (const c of BILLING_CURRENCIES) {
    if (prev.rates[c] !== next.rates[c]) parts.push(`rate ${c}: ${prev.rates[c]}→${next.rates[c]}`);
  }
  for (const p of next.plans) {
    const old = prev.plans.find((x) => x.id === p.id);
    if (!old) continue;
    for (const c of BILLING_CURRENCIES) {
      if (old.prices[c] !== p.prices[c]) parts.push(`${p.id} ${c}: ${old.prices[c]}→${p.prices[c]}`);
      const om = old.monthlyPrices?.[c];
      if (om !== p.monthlyPrices[c]) parts.push(`${p.id} monthly ${c}: ${om}→${p.monthlyPrices[c]}`);
    }
    if (old.monthlyValidityDays !== p.monthlyValidityDays) {
      parts.push(`${p.id} monthly validity: ${old.monthlyValidityDays}→${p.monthlyValidityDays}`);
    }
    if (old.validityDays !== p.validityDays) parts.push(`${p.id} validity: ${old.validityDays}→${p.validityDays}`);
    if (old.users !== p.users) parts.push(`${p.id} users: ${old.users}→${p.users}`);
    if (old.branches !== p.branches) parts.push(`${p.id} branches: ${old.branches}→${p.branches}`);
    if (old.active !== p.active) parts.push(`${p.id} active: ${old.active}→${p.active}`);
  }
  for (const m of next.methods) {
    const old = prev.methods.find((x) => x.id === m.id);
    if (old && JSON.stringify(old) !== JSON.stringify(m)) parts.push(`method ${m.id} updated`);
  }
  return parts.length ? parts.join("; ").slice(0, 900) : "no effective changes";
}
