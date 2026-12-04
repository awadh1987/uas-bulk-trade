import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  DEFAULT_PLANS,
  DEFAULT_RATES,
  convertAmount,
  normalizeCurrency,
  roundForCurrency,
} from "../src/lib/billing/subscriptionPlans";
import {
  PricingValidationError,
  defaultPricingConfig,
  getPricingConfig,
  savePricingConfig,
  summarizePricingChange,
  validatePricingConfig,
} from "../src/lib/billing/pricingStore";
import { computeGatewaySignature, getPaymentEngine, listPaymentMethods } from "../src/lib/billing/paymentEngines";

const billingDir = fs.mkdtempSync(path.join(os.tmpdir(), "ty-price-"));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ty-ovr-data-"));
const saved: Record<string, string | undefined> = {};
function setEnv(k: string, v: string | undefined) {
  if (!(k in saved)) saved[k] = process.env[k];
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}

const AGRI = ["علاقية", "قات", "قطفة", "حصاد", "مرشة", "مقطوف"];

describe("YER / USD / SAR multi-currency pricing", () => {
  before(() => {
    setEnv("TRADING_YE_BILLING_DIR", billingDir);
    setEnv("TRADING_YE_GATEWAY_CHECKOUT_URL", undefined);
    setEnv("TRADING_YE_GATEWAY_WEBHOOK_SECRET", undefined);
  });
  after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(billingDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("ships the agreed default annual prices in all three currencies", () => {
    const by = Object.fromEntries(DEFAULT_PLANS.map((p) => [p.id, p.prices]));
    assert.deepEqual(by.starter, { USD: 240, SAR: 900, YER: 130000 });
    assert.deepEqual(by.pro, { USD: 580, SAR: 2175, YER: 315000 });
    assert.deepEqual(by.enterprise, { USD: 1150, SAR: 4310, YER: 625000 });
  });

  it("converts via units-per-USD rates with per-currency rounding", () => {
    assert.equal(convertAmount(240, "USD", "SAR", DEFAULT_RATES), 900);
    assert.equal(convertAmount(240, "USD", "YER", DEFAULT_RATES), 129600);
    assert.equal(convertAmount(900, "SAR", "USD", DEFAULT_RATES), 240);
    assert.equal(convertAmount(375, "SAR", "YER", DEFAULT_RATES), 54000);
    assert.equal(convertAmount(10, "USD", "USD", DEFAULT_RATES), 10);
    assert.equal(roundForCurrency(10.456, "USD"), 10.46);
    assert.equal(roundForCurrency(1234.6, "YER"), 1235);
    assert.equal(normalizeCurrency("sar"), "SAR");
    assert.equal(normalizeCurrency("EUR", "USD"), "USD");
  });

  it("validates admin pricing edits", () => {
    const base = defaultPricingConfig();
    const bad = (mutate: (c: ReturnType<typeof defaultPricingConfig>) => void) => {
      const c = defaultPricingConfig();
      mutate(c);
      assert.throws(() => validatePricingConfig(c, "t@x.com"), PricingValidationError);
    };
    bad((c) => { c.rates.SAR = 0; });
    bad((c) => { c.rates.USD = 2; });
    bad((c) => { c.plans[0].prices.YER = -5; });
    bad((c) => { c.plans[1].prices.USD = Number.NaN; });
    bad((c) => { c.plans[2].users = 0; });
    bad((c) => { c.plans.forEach((p) => { p.active = false; }); });
    bad((c) => { c.methods.forEach((m) => { m.enabled = false; }); });
    bad((c) => { c.methods[1].currencies = []; });
    assert.doesNotThrow(() => validatePricingConfig(base, "t@x.com"));
  });

  it("persists admin edits atomically and summarizes the audit diff", () => {
    const edited = defaultPricingConfig();
    edited.plans[0].prices.USD = 250;
    edited.rates.YER = 560;
    edited.methods[1].accounts = [{ label: "Bank A", details: "IBAN-0001" }];
    const { previous, next } = savePricingConfig(edited, "admin@trading-ye.online");
    assert.equal(previous.plans[0].prices.USD, 240);
    assert.equal(next.updatedBy, "admin@trading-ye.online");
    const summary = summarizePricingChange(previous, next);
    assert.match(summary, /starter USD: 240→250/);
    assert.match(summary, /rate YER: 540→560/);
    assert.match(summary, /method BANK_TRANSFER updated/);
    assert.equal(getPricingConfig().plans[0].prices.USD, 250);
    assert.equal(fs.statSync(path.join(billingDir, "pricing.json")).mode & 0o077, 0);
  });

  it("exposes wallet, bank and card methods; card needs gateway env and respects currencies", () => {
    let methods = listPaymentMethods();
    assert.deepEqual(methods.map((m) => m.id), ["CARD_GATEWAY", "BANK_TRANSFER", "WALLET_TRANSFER"]);
    assert.equal(methods.find((m) => m.id === "CARD_GATEWAY")?.available, false);
    assert.equal(methods.find((m) => m.id === "BANK_TRANSFER")?.available, true);

    setEnv("TRADING_YE_GATEWAY_CHECKOUT_URL", "https://pay.example.com/co");
    setEnv("TRADING_YE_GATEWAY_WEBHOOK_SECRET", "unit-test-secret-0123456789");
    methods = listPaymentMethods();
    assert.equal(methods.find((m) => m.id === "CARD_GATEWAY")?.available, true);

    const card = getPaymentEngine("CARD_GATEWAY")!;
    for (const c of ["YER", "USD", "SAR"]) assert.equal(card.supportsCurrency(c), true);
    assert.equal(card.supportsCurrency("EUR"), false);
    const init = card.init({ id: "ORD-X", amount: 900, currency: "SAR" });
    assert.match(init.checkoutUrl || "", /currency=SAR/);
    const bank = getPaymentEngine("BANK_TRANSFER")!;
    assert.match(bank.init({ id: "O", amount: 1, currency: "YER" }).instructionsEn || "", /Bank A: IBAN-0001/);
  });

  it("keeps commercial labels free of agricultural terms", () => {
    const text = JSON.stringify(defaultPricingConfig());
    for (const w of AGRI) assert.equal(text.includes(w), false, w);
  });
});

describe("currency-aware orders, webhook and no-payment override engine", () => {
  const secret = "unit-test-secret-0123456789";
  let sub: typeof import("../src/lib/billing/subscriptionService");
  let ovr: typeof import("../src/lib/billing/registrationOverride");
  let issueCalls: Record<string, unknown>[] = [];

  before(async () => {
    setEnv("TRADING_YE_BILLING_DIR", billingDir);
    setEnv("UAS_DATA_DIR", dataDir);
    setEnv("TRADING_YE_GATEWAY_CHECKOUT_URL", "https://pay.example.com/co");
    setEnv("TRADING_YE_GATEWAY_WEBHOOK_SECRET", secret);
    sub = await import("../src/lib/billing/subscriptionService");
    ovr = await import("../src/lib/billing/registrationOverride");
    sub.setSubscriptionDepsForTests({
      isSlugTaken: async () => false,
      issueLicense: async (input) => {
        issueCalls.push(input);
        await new Promise((r) => setTimeout(r, 15));
        return { licenseId: `LIC-${String(input.slug)}`, slug: String(input.slug), workspaceUrl: "https://x" };
      },
    });
  });
  after(() => sub.setSubscriptionDepsForTests(null));

  const base = { plan: "pro", companyName: "Aden Trading", contactEmail: "a@example.com" };

  it("prices orders in the chosen currency and snapshots rates", async () => {
    for (const [cur, amt] of [["YER", 315000], ["USD", 580], ["SAR", 2175]] as const) {
      const { order } = await sub.createSubscriptionOrder({
        ...base, companyName: `Co ${cur}`, idempotencyKey: `key-cur-${cur}-0001`, method: "BANK_TRANSFER", currency: cur,
      });
      assert.equal(order.currency, cur);
      assert.equal(order.amount, amt);
      assert.equal(order.rateSnapshot?.SAR, 3.75);
      assert.ok(Math.abs((order.usdEquivalent || 0) - 580) < 5);
    }
    await assert.rejects(
      sub.createSubscriptionOrder({ ...base, idempotencyKey: "key-cur-eur-0001", method: "BANK_TRANSFER", currency: "EUR" }),
      /Unsupported currency/
    );
  });

  it("rejects methods that do not accept the currency or are disabled", async () => {
    const cfg = getPricingConfig();
    cfg.methods.find((m) => m.id === "WALLET_TRANSFER")!.currencies = ["YER"];
    savePricingConfig(cfg, "admin@trading-ye.online");
    await assert.rejects(
      sub.createSubscriptionOrder({ ...base, idempotencyKey: "key-wallet-usd-1", method: "WALLET_TRANSFER", currency: "USD" }),
      /does not accept USD/
    );
    const ok = await sub.createSubscriptionOrder({ ...base, companyName: "Wallet YER", idempotencyKey: "key-wallet-yer-1", method: "WALLET_TRANSFER", currency: "YER" });
    assert.equal(ok.order.status, "PENDING_PAYMENT");
  });

  it("applies admin price edits to new orders only", async () => {
    const before = await sub.createSubscriptionOrder({ ...base, companyName: "Before Edit", idempotencyKey: "key-edit-before-1", method: "BANK_TRANSFER", currency: "USD" });
    const cfg = getPricingConfig();
    cfg.plans.find((p) => p.id === "pro")!.prices.USD = 700;
    savePricingConfig(cfg, "admin@trading-ye.online");
    const after = await sub.createSubscriptionOrder({ ...base, companyName: "After Edit", idempotencyKey: "key-edit-after-01", method: "BANK_TRANSFER", currency: "USD" });
    assert.equal(before.order.amount, 580);
    assert.equal(after.order.amount, 700);
    const stored = await sub.getSubscriptionOrder(before.order.id);
    assert.equal(stored?.amount, 580);
  });

  it("gateway webhook enforces currency match (SAR payment for a USD order fails)", async () => {
    const { order } = await sub.createSubscriptionOrder({ ...base, companyName: "Card Cur", idempotencyKey: "key-card-cur-001", method: "CARD_GATEWAY", currency: "USD" });
    issueCalls = [];
    const body = JSON.stringify({ eventId: "evt_cur", orderId: order.id, status: "succeeded", amount: 9999, currency: "SAR" });
    const res = await sub.handleGatewayWebhook(body, `sha256=${computeGatewaySignature(body, secret)}`);
    assert.equal(res.ok && res.order.status, "FAILED");
    assert.equal(issueCalls.length, 0);
  });

  it("override: requires an audit reason and bounded overrides", async () => {
    const actor = { email: "admin@trading-ye.online", role: "SUPER_ADMIN" };
    const input = { idempotencyKey: "ovr-key-0000001", plan: "starter", companyName: "Free Co", adminEmail: "o@example.com", reason: "Pilot customer approved by CEO" };
    await assert.rejects(ovr.registerTenantWithoutPayment({ ...input, reason: "short" }, actor), /reason/i);
    await assert.rejects(ovr.registerTenantWithoutPayment({ ...input, validityDays: 99999 }, actor), /Validity days/);
    await assert.rejects(ovr.registerTenantWithoutPayment({ ...input, users: 0 }, actor), /Users/);
  });

  it("override: issues exactly one license, honors overrides, audits, and is idempotent under races", async () => {
    issueCalls = [];
    const actor = { email: "admin@trading-ye.online", role: "SUPER_ADMIN" };
    const input = {
      idempotencyKey: "ovr-key-0000002", plan: "starter", companyName: "Pilot Co",
      adminEmail: "pilot@example.com", reason: "Pilot customer approved by CEO",
      validityDays: 30, users: 9, branches: 4,
    };
    const results = await Promise.all([
      ovr.registerTenantWithoutPayment(input, actor),
      ovr.registerTenantWithoutPayment(input, actor),
      ovr.registerTenantWithoutPayment(input, actor),
    ]);
    assert.equal(issueCalls.length, 1);
    assert.equal(issueCalls[0].validityDays, 30);
    assert.equal(issueCalls[0].maxUsers, 9);
    assert.equal(issueCalls[0].maxBranches, 4);
    for (const r of results) {
      assert.equal(r.order.status, "LICENSE_ISSUED");
      assert.equal(r.order.licenseId, results[0].order.licenseId);
      assert.equal(r.order.amount, 0);
      assert.equal(r.order.paidSource, "ADMIN_OVERRIDE");
      assert.equal(r.order.override?.reason, input.reason);
    }
    assert.equal(results.filter((r) => r.created).length, 1);

    const gov = JSON.parse(fs.readFileSync(path.join(dataDir, "control-panel", "governance.json"), "utf8")) as {
      auditLogs: { actionType: string; details: string }[];
    };
    const types = gov.auditLogs.map((a) => a.actionType);
    assert.equal(types.filter((t) => t === "REGISTRATION_OVERRIDE_REQUESTED").length, 1);
    assert.equal(types.filter((t) => t === "REGISTRATION_OVERRIDE_LICENSE_ISSUED").length, 1);
    assert.ok(gov.auditLogs.some((a) => a.details.includes("Pilot customer approved by CEO")));
  });

  it("override orders cannot be approved/rejected through the manual-transfer path", async () => {
    const orders = await sub.listSubscriptionOrders();
    const o = orders.find((x) => x.method === "ADMIN_OVERRIDE")!;
    await assert.rejects(sub.decideManualPayment(o.id, "approve"), /manual/i);
    assert.equal(sub.toPublicOrder(o).isOverride, true);
  });
});
