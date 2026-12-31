import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { generateTenantSlug, validateTenantSlug } from "@/lib/tenant/tenantSlug";
import {
  getGatewayWebhookSecret,
  getPaymentEngine,
  verifyGatewaySignature,
  type PaymentMethodId,
} from "./paymentEngines";
import { getPricingConfig } from "./pricingStore";
import {
  convertAmount,
  normalizeBillingCycle,
  normalizeCurrency,
  planPriceFor,
  resolvePaymentMethodAlias,
  type BillingCycle,
  type BillingCurrency,
  type RegistrationMode,
  type SubscriptionPlanDef,
  type SubscriptionPlanId,
} from "./subscriptionPlans";

function findPlan(id: unknown, opts: { activeOnly: boolean }): SubscriptionPlanDef | null {
  const key = String(id || "").trim().toLowerCase();
  const plan = getPricingConfig().plans.find((p) => p.id === key) || null;
  return plan && (!opts.activeOnly || plan.active) ? plan : null;
}

export interface OrderOverride {
  reason: string;
  actorEmail: string;
  actorRole: string;
  at: string;
  validityDays?: number;
  users?: number;
  branches?: number;
}

import {
  activateTenantAfterPayment,
  registerPaidPermanentTenant,
  startThirtyDayTrial,
  TRIAL_DURATION_MS,
} from "./trialLifecycle";

export type OrderStatus =
  | "PENDING_PAYMENT"
  | "PENDING_VERIFICATION"
  | "PAID"
  | "LICENSE_ISSUED"
  | "REJECTED"
  | "FAILED";

export interface SubscriptionOrder {
  id: string;
  idempotencyKey: string;
  status: OrderStatus;
  plan: SubscriptionPlanId;
  method: PaymentMethodId | "ADMIN_OVERRIDE" | "FREE_TRIAL";
  registrationMode?: RegistrationMode;
  billingStatus?: "trial" | "active" | "paid_pending_verification";
  paymentMethodRaw?: string;
  paymentReference?: string | null;
  trialStartedAt?: string | null;
  trialEndsAt?: string | null;
  amount: number;
  currency: string;
  /** MONTHLY (30 days) or ANNUAL (365 days). */
  billingCycle?: BillingCycle;
  /** License validity in days fixed at order time. */
  validityDays?: number;
  /** Units per 1 USD at order time, so later rate edits never change existing orders. */
  rateSnapshot?: Record<BillingCurrency, number>;
  usdEquivalent?: number;
  override?: OrderOverride;
  companyName: string;
  nameAr: string;
  nameEn: string;
  slug: string;
  contactEmail: string;
  contactPhone: string;
  adminEmail: string;
  /** Owner / tenant-admin display name. */
  adminName?: string;
  /** AES-256-GCM encrypted customer-chosen password; cleared once the license is issued. */
  adminPasswordEnc?: string;
  checkoutUrl?: string;
  proof?: { reference: string; payerName: string; note: string; submittedAt: string };
  /** Payment proof files (PDF / images) uploaded for admin review. */
  attachments?: Array<{ id: string; fileName: string; mime: string; size: number; createdAt: string }>;
  processedEventIds: string[];
  paidAt?: string;
  paidSource?: "GATEWAY" | "MANUAL_VERIFIED" | "ADMIN_OVERRIDE";
  receiptNo?: string;
  licenseId?: string;
  licenseIssuedAt?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export class SubscriptionError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status = 400
  ) {
    super(message);
    this.name = "SubscriptionError";
  }
}

export interface IssuedLicenseResult {
  licenseId: string;
  slug: string;
  workspaceUrl: string;
}

export interface SubscriptionDeps {
  issueLicense: (input: Record<string, unknown>) => Promise<IssuedLicenseResult>;
  isSlugTaken: (slug: string) => Promise<boolean>;
}

let depsOverride: SubscriptionDeps | null = null;

/** Test hook: replace the license issuer / registry lookup. */
export function setSubscriptionDepsForTests(deps: SubscriptionDeps | null): void {
  depsOverride = deps;
}

async function getDeps(): Promise<SubscriptionDeps> {
  if (depsOverride) return depsOverride;
  const [{ issueSuperadminTenantLicense }, { findTenantBySlug }, { resolveLicenseDataDirectory }] =
    await Promise.all([
      import("@/lib/licensing/superadminLicenseService"),
      import("@/lib/tenant/tenantRegistry"),
      import("@/lib/licensing/verifier"),
    ]);
  return {
    issueLicense: (input) => issueSuperadminTenantLicense(input),
    isSlugTaken: async (slug) =>
      Boolean(findTenantBySlug(slug)) ||
      fs.existsSync(/*turbopackIgnore: true*/ path.join(resolveLicenseDataDirectory(), "licenses", slug)),
  };
}

// ---------------------------------------------------------------------------
// File-backed order store (atomic writes, serialized in-process)
// ---------------------------------------------------------------------------
function billingDir(): string {
  const override = (process.env.TRADING_YE_BILLING_DIR || "").trim();
  const dir = override
    ? path.resolve(/*turbopackIgnore: true*/ override)
    : path.join(/*turbopackIgnore: true*/ (process.env.UAS_DATA_DIR || "").trim() || path.join(process.cwd(), "data"), "billing");
  fs.mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true, mode: 0o700 });
  return dir;
}

function ordersFile(): string {
  return path.join(billingDir(), "orders.json");
}

function readOrders(): SubscriptionOrder[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ ordersFile(), "utf8"));
    return Array.isArray(parsed) ? (parsed as SubscriptionOrder[]) : [];
  } catch {
    return [];
  }
}

function writeOrders(orders: SubscriptionOrder[]): void {
  const file = ordersFile();
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(/*turbopackIgnore: true*/ tmp, JSON.stringify(orders, null, 2), { mode: 0o600 });
  fs.renameSync(/*turbopackIgnore: true*/ tmp, /*turbopackIgnore: true*/ file);
}

let storeChain: Promise<unknown> = Promise.resolve();
function withStoreLock<T>(fn: () => T | Promise<T>): Promise<T> {
  const run = storeChain.then(fn, fn);
  storeChain = run.catch(() => undefined);
  return run;
}

const orderChains = new Map<string, Promise<unknown>>();
function withOrderLock<T>(orderId: string, fn: () => Promise<T>): Promise<T> {
  const prev = orderChains.get(orderId) || Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => undefined);
  orderChains.set(orderId, tail);
  void tail.then(() => {
    if (orderChains.get(orderId) === tail) orderChains.delete(orderId);
  });
  return run;
}

function updateOrder(id: string, mutate: (o: SubscriptionOrder) => void): Promise<SubscriptionOrder> {
  return withStoreLock(() => {
    const orders = readOrders();
    const order = orders.find((o) => o.id === id);
    if (!order) throw new SubscriptionError("Order not found", "ORDER_NOT_FOUND", 404);
    mutate(order);
    order.updatedAt = new Date().toISOString();
    writeOrders(orders);
    return order;
  });
}

// ---------------------------------------------------------------------------
// Order access tokens (deterministic HMAC so idempotent replays return the same token)
// ---------------------------------------------------------------------------
function billingSecret(): string {
  const fromEnv = (process.env.TRADING_YE_BILLING_SECRET || "").trim();
  if (fromEnv.length >= 16) return fromEnv;
  const file = path.join(billingDir(), ".secret");
  try {
    const existing = fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8").trim();
    if (existing.length >= 32) return existing;
  } catch {
    // generate below
  }
  const generated = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(/*turbopackIgnore: true*/ file, generated, { mode: 0o600 });
  return generated;
}

function pwKey(): Buffer {
  return crypto.createHash("sha256").update(`pw:${billingSecret()}`).digest();
}

export function encryptOrderSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", pwKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), ct].map((b) => b.toString("base64")).join(".");
}

export function decryptOrderSecret(enc: string): string | null {
  try {
    const [iv, tag, ct] = enc.split(".").map((p) => Buffer.from(p, "base64"));
    const decipher = crypto.createDecipheriv("aes-256-gcm", pwKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export function computeOrderAccessToken(orderId: string): string {
  return crypto.createHmac("sha256", billingSecret()).update(`order:${orderId}`).digest("hex");
}

export function verifyOrderAccessToken(orderId: string, token: unknown): boolean {
  const given = String(token || "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(given)) return false;
  const expected = computeOrderAccessToken(orderId);
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
export interface CreateOrderInput {
  idempotencyKey: string;
  registrationMode?: string;
  plan?: string;
  method?: string;
  currency?: string;
  billingCycle?: string;
  companyName: string;
  nameAr?: string;
  nameEn?: string;
  preferredSlug?: string;
  contactEmail: string;
  contactPhone?: string;
  adminEmail?: string;
  adminName?: string;
  /** Optional customer-chosen initial password (8-64 chars). Omit to auto-generate. */
  adminPassword?: string;
  paymentReference?: string;
  paymentAmount?: number;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function cleanText(v: unknown, max: number): string {
  return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

export function toPublicOrder(order: SubscriptionOrder) {
  return {
    id: order.id,
    status: order.status,
    plan: order.plan,
    method: order.method,
    registrationMode: order.registrationMode || (order.method === "FREE_TRIAL" ? "trial_30d" : "paid_permanent"),
    billingStatus: order.billingStatus || (order.proof ? "paid_pending_verification" : "active"),
    paymentMethodRaw: order.paymentMethodRaw || String(order.method || "none").toLowerCase(),
    paymentReference: order.paymentReference ?? order.proof?.reference ?? null,
    trialStartedAt: order.trialStartedAt ?? null,
    trialEndsAt: order.trialEndsAt ?? null,
    amount: order.amount,
    currency: order.currency,
    billingCycle: order.billingCycle || "ANNUAL",
    validityDays: order.validityDays,
    isOverride: Boolean(order.override),
    companyName: order.companyName,
    slug: order.slug,
    checkoutUrl: order.checkoutUrl,
    proofSubmitted: Boolean(order.proof),
    attachmentCount: order.attachments?.length ?? 0,
    receiptNo: order.receiptNo,
    paidAt: order.paidAt,
    licenseId: order.licenseId,
    licenseIssuedAt: order.licenseIssuedAt,
    createdAt: order.createdAt,
  };
}

export async function createSubscriptionOrder(
  input: CreateOrderInput,
  internal?: { override: OrderOverride }
): Promise<{ order: SubscriptionOrder; accessToken: string; created: boolean }> {
  const key = String(input.idempotencyKey || "").trim();
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(key)) {
    throw new SubscriptionError("Idempotency key must be 8-64 chars [A-Za-z0-9_-]", "INVALID_IDEMPOTENCY_KEY");
  }
  const rawMode = String(input.registrationMode || "").trim().toLowerCase();
  const rawMethodInput = String(input.method || "").trim().toLowerCase();
  let registrationMode: RegistrationMode;
  if (rawMode) {
    if (rawMode !== "trial_30d" && rawMode !== "paid_permanent") {
      throw new SubscriptionError(
        "Invalid registration_mode; expected 'trial_30d' or 'paid_permanent'",
        "INVALID_REGISTRATION_MODE"
      );
    }
    registrationMode = rawMode;
  } else {
    registrationMode =
      !rawMethodInput || rawMethodInput === "none" || rawMethodInput === "free_trial"
        ? "trial_30d"
        : "paid_permanent";
  }

  const requestedPlan = String(input.plan || "").trim() || (registrationMode === "trial_30d" ? "starter" : "pro");
  const plan = findPlan(requestedPlan, { activeOnly: !internal });
  if (!plan) throw new SubscriptionError("Invalid plan", "INVALID_PLAN");
  const currency = normalizeCurrency(input.currency, "USD");
  if (input.currency && String(input.currency).toUpperCase() !== currency) {
    throw new SubscriptionError("Unsupported currency (YER, USD, SAR)", "INVALID_CURRENCY");
  }
  const rawCycle = String(input.billingCycle || "").trim().toUpperCase();
  if (rawCycle && rawCycle !== "MONTHLY" && rawCycle !== "ANNUAL" && rawCycle !== "YEARLY") {
    throw new SubscriptionError("billingCycle must be MONTHLY or ANNUAL", "INVALID_CYCLE");
  }
  const billingCycle = normalizeBillingCycle(rawCycle, registrationMode === "trial_30d" ? "MONTHLY" : "ANNUAL");

  let engine: ReturnType<typeof getPaymentEngine> = null;
  let paymentMethodRaw = "none";
  if (!internal && registrationMode === "paid_permanent") {
    const alias = resolvePaymentMethodAlias(input.method || "kuraimi");
    engine = alias ? getPaymentEngine(alias.engineId) : null;
    if (!engine || !alias) throw new SubscriptionError("Invalid payment method", "INVALID_METHOD");
    if (!engine.isAvailable()) {
      throw new SubscriptionError("Payment method is not available", "METHOD_UNAVAILABLE", 503);
    }
    if (!engine.supportsCurrency(currency)) {
      throw new SubscriptionError(`Payment method does not accept ${currency}`, "CURRENCY_NOT_SUPPORTED");
    }
    paymentMethodRaw = alias.rawMethod;
  } else if (internal) {
    paymentMethodRaw = "admin_override";
  }
  const companyName = cleanText(input.companyName, 150);
  if (companyName.length < 2) throw new SubscriptionError("Company name is required", "INVALID_COMPANY_NAME");
  const contactEmail = cleanText(input.contactEmail, 160).toLowerCase();
  if (!EMAIL_RE.test(contactEmail)) throw new SubscriptionError("Invalid contact email", "INVALID_EMAIL");
  const adminEmail = cleanText(input.adminEmail || contactEmail, 160).toLowerCase();
  if (!EMAIL_RE.test(adminEmail)) throw new SubscriptionError("Invalid admin email", "INVALID_EMAIL");

  const rawPassword = typeof input.adminPassword === "string" ? input.adminPassword : "";
  if (rawPassword && (rawPassword.length < 8 || rawPassword.length > 64)) {
    throw new SubscriptionError("Password must be 8-64 characters", "INVALID_PASSWORD");
  }

  const deps = await getDeps();

  return withStoreLock(async () => {
    const orders = readOrders();
    const existing = orders.find((o) => o.idempotencyKey === key);
    if (existing) {
      if (existing.contactEmail.toLowerCase() !== contactEmail) {
        throw new SubscriptionError(
          "Idempotency key is already bound to a different account",
          "IDEMPOTENCY_CONFLICT",
          409
        );
      }
      return { order: existing, accessToken: computeOrderAccessToken(existing.id), created: false };
    }

    const reserved = new Set(
      orders.filter((o) => o.status !== "REJECTED").map((o) => o.slug)
    );
    const preferred = cleanText(input.preferredSlug, 40).toLowerCase();
    let slug = "";
    if (preferred) {
      const check = validateTenantSlug(preferred);
      if (!check.valid) throw new SubscriptionError(check.error || "Invalid slug", "INVALID_SLUG");
      if (reserved.has(check.normalized) || (await deps.isSlugTaken(check.normalized))) {
        throw new SubscriptionError("Workspace address is already taken", "SLUG_TAKEN", 409);
      }
      slug = check.normalized;
    } else {
      const taken = new Set(reserved);
      for (let i = 0; i < 50 && !slug; i++) {
        const candidate = generateTenantSlug(companyName, {
          existingSlugs: taken,
          rootDomain: "trading-ye.online",
        }).slug;
        if (await deps.isSlugTaken(candidate)) taken.add(candidate);
        else slug = candidate;
      }
      if (!slug) throw new SubscriptionError("Could not allocate workspace address", "SLUG_TAKEN", 409);
    }

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const id = `ORD-${nowMs.toString(36).toUpperCase()}${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const rates = getPricingConfig().rates;
    const cyclePrice = planPriceFor(plan, billingCycle, currency);
    if (!Number.isFinite(cyclePrice.amount) || cyclePrice.amount <= 0) {
      throw new SubscriptionError("Invalid plan pricing configuration", "INVALID_PLAN_PRICE", 400);
    }
    const isTrial = !internal && registrationMode === "trial_30d";
    const amount = internal ? 0 : isTrial ? 0 : cyclePrice.amount;
    const validityDays = isTrial ? 30 : cyclePrice.validityDays;
    const trialStartedAt = isTrial ? now : null;
    const trialEndsAt = isTrial ? new Date(nowMs + TRIAL_DURATION_MS).toISOString() : null;
    const init = engine ? engine.init({ id, amount, currency }) : null;
    const order: SubscriptionOrder = {
      id,
      idempotencyKey: key,
      status: "PENDING_PAYMENT",
      plan: plan.id,
      method: internal ? "ADMIN_OVERRIDE" : isTrial ? "FREE_TRIAL" : engine!.id,
      registrationMode: internal ? "paid_permanent" : registrationMode,
      billingStatus: isTrial ? "trial" : "active",
      paymentMethodRaw,
      paymentReference: null,
      trialStartedAt,
      trialEndsAt,
      amount,
      currency,
      billingCycle,
      validityDays,
      rateSnapshot: { ...rates },
      usdEquivalent: convertAmount(amount, currency, "USD", rates),
      ...(internal ? { override: internal.override } : {}),
      companyName,
      nameAr: cleanText(input.nameAr, 150) || companyName,
      nameEn: cleanText(input.nameEn, 150) || companyName,
      slug,
      contactEmail,
      contactPhone: cleanText(input.contactPhone, 40),
      adminEmail,
      adminName: cleanText(input.adminName, 100) || undefined,
      ...(rawPassword ? { adminPasswordEnc: encryptOrderSecret(rawPassword) } : {}),
      checkoutUrl: init?.checkoutUrl,
      processedEventIds: [],
      createdAt: now,
      updatedAt: now,
    };
    orders.push(order);
    writeOrders(orders);

    if (isTrial) {
      try {
        const issued = await deps.issueLicense({
          slug,
          companyName,
          nameAr: order.nameAr,
          nameEn: order.nameEn,
          plan: plan.id,
          validityDays: 30,
          maxUsers: plan.users,
          maxBranches: plan.branches,
          adminEmail,
          adminUsername: "admin",
          adminName: order.adminName,
          adminPassword: rawPassword || randomAdminPassword(),
          provisionTenant: true,
        });
        order.status = "LICENSE_ISSUED";
        order.licenseId = issued.licenseId;
        order.licenseIssuedAt = new Date().toISOString();
        order.adminPasswordEnc = undefined;
        order.updatedAt = new Date().toISOString();
        const latest = readOrders();
        const idx = latest.findIndex((o) => o.id === id);
        if (idx >= 0) {
          latest[idx] = order;
          writeOrders(latest);
        }
        await startThirtyDayTrial({
          tenantId: slug,
          slug,
          companyName,
          nameAr: order.nameAr,
          nameEn: order.nameEn,
          plan: plan.id,
        }).catch((e) => console.warn("[Trial Lifecycle]", e));
      } catch (err) {
        order.lastError = (err instanceof Error ? err.message : "Trial provisioning failed").slice(0, 300);
        order.updatedAt = new Date().toISOString();
        const latest = readOrders();
        const idx = latest.findIndex((o) => o.id === id);
        if (idx >= 0) {
          latest[idx] = order;
          writeOrders(latest);
        }
        throw err;
      }
    } else if (!internal) {
      await registerPaidPermanentTenant({
        tenantId: slug,
        slug,
        companyName,
        nameAr: order.nameAr,
        nameEn: order.nameEn,
        plan: plan.id,
      }).catch((e) => console.warn("[Paid Permanent Registry]", e));
    }

    return { order, accessToken: computeOrderAccessToken(id), created: true };
  });
}

export async function getSubscriptionOrder(id: string): Promise<SubscriptionOrder | null> {
  return withStoreLock(() => readOrders().find((o) => o.id === id) || null);
}

export async function listSubscriptionOrders(): Promise<SubscriptionOrder[]> {
  return withStoreLock(() => readOrders().sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
}

/** Manual transfer proof submission (bank/wallet). Moves the order to PENDING_VERIFICATION. */
export async function submitTransferProof(
  orderId: string,
  input: { reference: string; payerName?: string; note?: string }
): Promise<SubscriptionOrder> {
  const reference = cleanText(input.reference, 80);
  if (reference.length < 4) {
    throw new SubscriptionError("Transfer reference is required (min 4 chars)", "INVALID_REFERENCE");
  }
  return withStoreLock(() => {
    const orders = readOrders();
    const order = orders.find((o) => o.id === orderId);
    if (!order) throw new SubscriptionError("Order not found", "ORDER_NOT_FOUND", 404);
    if (getPaymentEngine(order.method)?.kind !== "manual") {
      throw new SubscriptionError("Proof is only accepted for manual transfers", "NOT_MANUAL");
    }
    if (order.status === "LICENSE_ISSUED" || order.status === "PAID") return order;
    if (order.status === "REJECTED") {
      throw new SubscriptionError("Order was rejected", "ORDER_REJECTED", 409);
    }
    const dup = orders.find(
      (o) => o.id !== order.id && o.proof?.reference.toLowerCase() === reference.toLowerCase()
    );
    if (dup) throw new SubscriptionError("Transfer reference already used", "DUPLICATE_REFERENCE", 409);
    order.proof = {
      reference,
      payerName: cleanText(input.payerName, 120),
      note: cleanText(input.note, 400),
      submittedAt: new Date().toISOString(),
    };
    order.paymentReference = reference;
    order.billingStatus = "paid_pending_verification";
    order.status = "PENDING_VERIFICATION";
    order.updatedAt = new Date().toISOString();
    writeOrders(orders);
    return order;
  });
}

function randomAdminPassword(): string {
  return crypto.randomBytes(12).toString("base64url");
}

function buildReceiptNo(): string {
  const d = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  return `RCP-${d}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

/**
 * Idempotent: marks the order paid and issues exactly one license. Replays (duplicate webhooks,
 * double-clicks, retries after issuer failure) never create a second license.
 */
export async function confirmPaymentAndIssueLicense(
  orderId: string,
  source: "GATEWAY" | "MANUAL_VERIFIED" | "ADMIN_OVERRIDE",
  /** Invoked exactly once, inside the order lock, when this call newly issues the license. */
  onIssued?: (order: SubscriptionOrder) => void
): Promise<SubscriptionOrder> {
  return withOrderLock(orderId, async () => {
    const current = await getSubscriptionOrder(orderId);
    if (!current) throw new SubscriptionError("Order not found", "ORDER_NOT_FOUND", 404);
    if (current.status === "LICENSE_ISSUED" && current.licenseId) return current;
    if (current.status === "REJECTED") {
      throw new SubscriptionError("Order was rejected", "ORDER_REJECTED", 409);
    }

    const paid = await updateOrder(orderId, (o) => {
      if (o.status !== "PAID") {
        o.status = "PAID";
        o.paidAt = new Date().toISOString();
        o.paidSource = source;
        o.receiptNo = o.receiptNo || buildReceiptNo();
      }
    });

    const plan = findPlan(paid.plan, { activeOnly: false });
    if (!plan) throw new SubscriptionError("Invalid plan on order", "INVALID_PLAN", 500);
    const deps = await getDeps();
    try {
      const issued = await deps.issueLicense({
        slug: paid.slug,
        companyName: paid.companyName,
        nameAr: paid.nameAr,
        nameEn: paid.nameEn,
        plan: plan.id,
        validityDays: paid.override?.validityDays ?? paid.validityDays ?? plan.validityDays,
        maxUsers: paid.override?.users ?? plan.users,
        maxBranches: paid.override?.branches ?? plan.branches,
        adminEmail: paid.adminEmail,
        adminUsername: "admin",
        adminName: paid.adminName,
        adminPassword:
          (paid.adminPasswordEnc && decryptOrderSecret(paid.adminPasswordEnc)) || randomAdminPassword(),
        provisionTenant: true,
      });
      const done = await updateOrder(orderId, (o) => {
        o.status = "LICENSE_ISSUED";
        o.billingStatus = "active";
        o.licenseId = issued.licenseId;
        o.licenseIssuedAt = new Date().toISOString();
        o.lastError = undefined;
        o.adminPasswordEnc = undefined;
      });
        await activateTenantAfterPayment({ tenantIdOrSlug: done.slug || done.companyName, planId: done.plan }).catch((e) => console.warn("[Trial Lifecycle]", e));
      if (Number(done.amount) > 0 && source !== "ADMIN_OVERRIDE") {
        try {
          const { recordPaidSubscriptionOrderToGl } = await import("./saasBillingGlEngine");
          await recordPaidSubscriptionOrderToGl(done);
        } catch (glErr) {
          console.warn("[SaaS Billing GL] Deferred revenue GL posting skipped/warn:", glErr);
        }
      }
      onIssued?.(done);
      return done;
    } catch (err) {
      await updateOrder(orderId, (o) => {
        o.lastError = (err instanceof Error ? err.message : "Issuance failed").slice(0, 300);
      });
      throw err;
    }
  });
}

export interface GatewayEventPayload {
  eventId?: unknown;
  orderId?: unknown;
  status?: unknown;
  amount?: unknown;
  currency?: unknown;
}

/** Verifies the HMAC signature then applies a gateway event idempotently. */
export async function handleGatewayWebhook(
  rawBody: string,
  signatureHeader: string | null | undefined
): Promise<{ ok: true; duplicate: boolean; order: SubscriptionOrder } | { ok: false; status: number; error: string }> {
  const secret = getGatewayWebhookSecret();
  if (!secret) return { ok: false, status: 503, error: "Gateway not configured" };
  if (!verifyGatewaySignature(rawBody, signatureHeader, secret)) {
    return { ok: false, status: 401, error: "Invalid signature" };
  }
  let payload: GatewayEventPayload;
  try {
    payload = JSON.parse(rawBody) as GatewayEventPayload;
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON" };
  }
  const eventId = cleanText(payload.eventId, 100);
  const orderId = cleanText(payload.orderId, 60);
  if (!eventId || !orderId) return { ok: false, status: 400, error: "eventId and orderId are required" };

  const order = await getSubscriptionOrder(orderId);
  if (!order) return { ok: false, status: 404, error: "Order not found" };
  if (order.method !== "CARD_GATEWAY") return { ok: false, status: 409, error: "Order is not a gateway order" };

  if (order.processedEventIds.includes(eventId)) {
    return { ok: true, duplicate: true, order };
  }
  await updateOrder(orderId, (o) => {
    if (!o.processedEventIds.includes(eventId)) o.processedEventIds.push(eventId);
  });

  const status = String(payload.status || "").toLowerCase();
  if (status !== "succeeded" && status !== "paid") {
    const failed = await updateOrder(orderId, (o) => {
      if (o.status === "PENDING_PAYMENT") o.status = "FAILED";
    });
    return { ok: true, duplicate: false, order: failed };
  }

  const amount = Number(payload.amount);
  const currency = String(payload.currency || "").toUpperCase();
  if (!Number.isFinite(amount) || amount + 0.005 < order.amount || currency !== order.currency) {
    const failed = await updateOrder(orderId, (o) => {
      if (o.status === "PENDING_PAYMENT") o.status = "FAILED";
      o.lastError = "AMOUNT_OR_CURRENCY_MISMATCH";
    });
    return { ok: true, duplicate: false, order: failed };
  }

  const confirmed = await confirmPaymentAndIssueLicense(orderId, "GATEWAY");
  return { ok: true, duplicate: false, order: confirmed };
}

/** Platform-admin decision on a manual transfer. */
export async function decideManualPayment(
  orderId: string,
  decision: "approve" | "reject"
): Promise<SubscriptionOrder> {
  const order = await getSubscriptionOrder(orderId);
  if (!order) throw new SubscriptionError("Order not found", "ORDER_NOT_FOUND", 404);
  if (getPaymentEngine(order.method)?.kind !== "manual") {
    throw new SubscriptionError("Only manual transfers can be verified by an admin", "NOT_MANUAL");
  }
  if (decision === "reject") {
    if (order.status === "LICENSE_ISSUED" || order.status === "PAID") {
      throw new SubscriptionError("Order already paid", "ALREADY_PAID", 409);
    }
    return updateOrder(orderId, (o) => {
      o.status = "REJECTED";
    });
  }
  if (!order.proof) {
    throw new SubscriptionError("No transfer proof submitted", "NO_PROOF", 409);
  }
  return confirmPaymentAndIssueLicense(orderId, "MANUAL_VERIFIED");
}

/** Records an uploaded proof file on a manual-transfer order that is still awaiting payment/review. */
export async function addOrderAttachment(
  orderId: string,
  meta: { id: string; fileName: string; mime: string; size: number; createdAt: string }
): Promise<SubscriptionOrder> {
  return withStoreLock(() => {
    const orders = readOrders();
    const order = orders.find((o) => o.id === orderId);
    if (!order) throw new SubscriptionError("Order not found", "ORDER_NOT_FOUND", 404);
    if (getPaymentEngine(order.method)?.kind !== "manual") {
      throw new SubscriptionError("Attachments are only accepted for manual transfers", "NOT_MANUAL");
    }
    if (order.status !== "PENDING_PAYMENT" && order.status !== "PENDING_VERIFICATION") {
      throw new SubscriptionError("Order no longer accepts attachments", "ORDER_CLOSED", 409);
    }
    const list = order.attachments || [];
    if (!list.some((a) => a.id === meta.id)) list.push(meta);
    order.attachments = list;
    order.updatedAt = new Date().toISOString();
    writeOrders(orders);
    return order;
  });
}
