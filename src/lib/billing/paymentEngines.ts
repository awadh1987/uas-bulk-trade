import crypto from "node:crypto";

export type PaymentMethodId = "CARD_GATEWAY" | "BANK_TRANSFER" | "WALLET_TRANSFER";

export interface PaymentMethodInfo {
  id: PaymentMethodId;
  kind: "gateway" | "manual";
  labelAr: string;
  labelEn: string;
  available: boolean;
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
  isAvailable(): boolean;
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

const cardGatewayEngine: PaymentEngine = {
  id: "CARD_GATEWAY",
  kind: "gateway",
  labelAr: "بطاقة / بوابة دفع إلكترونية",
  labelEn: "Card / online payment gateway",
  isAvailable: () => Boolean(env("TRADING_YE_GATEWAY_CHECKOUT_URL") && getGatewayWebhookSecret()),
  init(order) {
    const base = env("TRADING_YE_GATEWAY_CHECKOUT_URL");
    let checkoutUrl: string | undefined;
    if (base) {
      try {
        const url = new URL(base);
        if (url.protocol === "https:") {
          url.searchParams.set("order", order.id);
          url.searchParams.set("amount", order.amount.toFixed(2));
          url.searchParams.set("currency", order.currency);
          checkoutUrl = url.toString();
        }
      } catch {
        checkoutUrl = undefined;
      }
    }
    return { nextStatus: "PENDING_PAYMENT", checkoutUrl };
  },
};

function manualInstructions(kind: "BANK" | "WALLET") {
  return {
    ar:
      env(`TRADING_YE_${kind}_INSTRUCTIONS_AR`) ||
      "حوّل المبلغ إلى الحساب المعتمد ثم أرسل رقم المرجع وصورة/بيانات الإيصال للتحقق. سيصدر الترخيص تلقائياً بعد اعتماد الدفع.",
    en:
      env(`TRADING_YE_${kind}_INSTRUCTIONS_EN`) ||
      "Transfer the amount to the approved account, then submit the transfer reference/receipt details for verification. Your license is issued automatically once payment is approved.",
  };
}

function makeManualEngine(id: "BANK_TRANSFER" | "WALLET_TRANSFER"): PaymentEngine {
  const kind = id === "BANK_TRANSFER" ? "BANK" : "WALLET";
  return {
    id,
    kind: "manual",
    labelAr: id === "BANK_TRANSFER" ? "تحويل بنكي" : "تحويل عبر محفظة إلكترونية",
    labelEn: id === "BANK_TRANSFER" ? "Bank transfer" : "E-wallet transfer",
    isAvailable: () => true,
    init() {
      const text = manualInstructions(kind);
      return { nextStatus: "PENDING_PAYMENT", instructionsAr: text.ar, instructionsEn: text.en };
    },
  };
}

const ENGINES: Record<PaymentMethodId, PaymentEngine> = {
  CARD_GATEWAY: cardGatewayEngine,
  BANK_TRANSFER: makeManualEngine("BANK_TRANSFER"),
  WALLET_TRANSFER: makeManualEngine("WALLET_TRANSFER"),
};

export function getPaymentEngine(method: unknown): PaymentEngine | null {
  const key = String(method || "").trim().toUpperCase() as PaymentMethodId;
  return Object.prototype.hasOwnProperty.call(ENGINES, key) ? ENGINES[key] : null;
}

export function listPaymentMethods(): PaymentMethodInfo[] {
  return (Object.values(ENGINES) as PaymentEngine[]).map((e) => ({
    id: e.id,
    kind: e.kind,
    labelAr: e.labelAr,
    labelEn: e.labelEn,
    available: e.isAvailable(),
  }));
}
