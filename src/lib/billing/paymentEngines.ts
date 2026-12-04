import crypto from "node:crypto";

import { getPricingConfig } from "./pricingStore";
import type { BillingCurrency, PaymentMethodConfig, PaymentMethodKey } from "./subscriptionPlans";

export type PaymentMethodId = PaymentMethodKey;

export interface PaymentMethodInfo {
  id: PaymentMethodId;
  kind: "gateway" | "manual";
  labelAr: string;
  labelEn: string;
  available: boolean;
  currencies: BillingCurrency[];
  accounts: { label: string; details: string }[];
}

export interface PaymentInitResult {
  /** Next state of the order after initialization. */
  nextStatus: "PENDING_PAYMENT";
  checkoutUrl?: string;
  instructionsAr?: string;
  instructionsEn?: string;
}

export interface PaymentEngineOrderRef {
  id: string;
  amount: number;
  currency: string;
}

export interface PaymentEngine {
  id: PaymentMethodId;
  kind: "gateway" | "manual";
  labelAr: string;
  labelEn: string;
  currencies: BillingCurrency[];
  isAvailable(): boolean;
  supportsCurrency(currency: string): boolean;
  init(order: PaymentEngineOrderRef): PaymentInitResult;
}

function env(name: string): string {
  return String(process.env[name] || "").trim();
}

export function computeGatewaySignature(rawBody: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
}

export function verifyGatewaySignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secret: string
): boolean {
  if (!secret || !signatureHeader) return false;
  const cleaned = signatureHeader.trim().replace(/^sha256=/i, "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleaned)) return false;
  const expected = computeGatewaySignature(rawBody, secret);
  return crypto.timingSafeEqual(Buffer.from(cleaned, "utf8"), Buffer.from(expected, "utf8"));
}

export function getGatewayWebhookSecret(): string {
  return env("TRADING_YE_GATEWAY_WEBHOOK_SECRET");
}

function withAccounts(text: string, cfg: PaymentMethodConfig): string {
  if (cfg.accounts.length === 0) return text;
  const lines = cfg.accounts.map((a) => `${a.label}: ${a.details}`);
  return `${text}\n${lines.join("\n")}`.trim();
}

function buildCheckoutUrl(order: PaymentEngineOrderRef): string | undefined {
  const base = env("TRADING_YE_GATEWAY_CHECKOUT_URL");
  if (!base) return undefined;
  try {
    const url = new URL(base);
    if (url.protocol !== "https:") return undefined;
    url.searchParams.set("order", order.id);
    url.searchParams.set("amount", order.amount.toFixed(2));
    url.searchParams.set("currency", order.currency);
    return url.toString();
  } catch {
    return undefined;
  }
}

function engineFromConfig(cfg: PaymentMethodConfig): PaymentEngine {
  return {
    id: cfg.id,
    kind: cfg.kind,
    labelAr: cfg.labelAr,
    labelEn: cfg.labelEn,
    currencies: cfg.currencies,
    isAvailable: () =>
      cfg.enabled &&
      (cfg.kind === "manual" || Boolean(env("TRADING_YE_GATEWAY_CHECKOUT_URL") && getGatewayWebhookSecret())),
    supportsCurrency: (currency) => cfg.currencies.includes(String(currency).toUpperCase() as BillingCurrency),
    init(order) {
      if (cfg.kind === "gateway") {
        return {
          nextStatus: "PENDING_PAYMENT",
          checkoutUrl: buildCheckoutUrl(order),
          instructionsAr: cfg.instructionsAr,
          instructionsEn: cfg.instructionsEn,
        };
      }
      return {
        nextStatus: "PENDING_PAYMENT",
        instructionsAr: withAccounts(cfg.instructionsAr, cfg),
        instructionsEn: withAccounts(cfg.instructionsEn, cfg),
      };
    },
  };
}

export function getPaymentEngine(method: unknown): PaymentEngine | null {
  const key = String(method || "").trim().toUpperCase();
  const cfg = getPricingConfig().methods.find((m) => m.id === key);
  return cfg ? engineFromConfig(cfg) : null;
}

export function listPaymentMethods(): PaymentMethodInfo[] {
  return getPricingConfig().methods.map((cfg) => {
    const e = engineFromConfig(cfg);
    return {
      id: cfg.id,
      kind: cfg.kind,
      labelAr: cfg.labelAr,
      labelEn: cfg.labelEn,
      available: e.isAvailable(),
      currencies: cfg.currencies,
      accounts: cfg.accounts,
    };
  });
}
