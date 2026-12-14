import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ty-dual-mode-"));

describe("trading-ye dual-mode registration (trial_30d vs paid_permanent)", () => {
  let sub: typeof import("../src/lib/billing/subscriptionService");
  let createRoute: typeof import("../src/app/api/public/subscriptions/route");
  let getRoute: typeof import("../src/app/api/public/subscriptions/[orderId]/route");
  let proofRoute: typeof import("../src/app/api/public/subscriptions/[orderId]/proof/route");
  const issued: Record<string, unknown>[] = [];

  before(async () => {
    process.env.TRADING_YE_BILLING_DIR = path.join(tmp, "billing");
    process.env.TRADING_YE_PRICING_FILE = path.join(tmp, "pricing.json");
    process.env.TRADING_YE_ATTACHMENTS_DIR = path.join(tmp, "att");
    sub = await import("../src/lib/billing/subscriptionService");
    createRoute = await import("../src/app/api/public/subscriptions/route");
    getRoute = await import("../src/app/api/public/subscriptions/[orderId]/route");
    proofRoute = await import("../src/app/api/public/subscriptions/[orderId]/proof/route");
    sub.setSubscriptionDepsForTests({
      isSlugTaken: async () => false,
      issueLicense: async (input) => {
        issued.push(input);
        return {
          licenseId: `LIC-${String(input.slug)}`,
          slug: String(input.slug),
          workspaceUrl: `https://${String(input.slug)}.trading-ye.online`,
        };
      },
    });
  });

  after(() => {
    sub.setSubscriptionDepsForTests(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("activates 30-day free trial immediately when registration_mode is omitted or trial_30d", async () => {
    const req = new NextRequest("https://trading-ye.online/api/public/subscriptions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "dual-trial-default-001",
      },
      body: JSON.stringify({
        companyName: "شركة النجم للتجارة",
        preferredSlug: "alnajm-trial",
        contactEmail: "owner@alnajm.ye",
        adminName: "أحمد النجم",
        contactPhone: "+967771234567",
      }),
    });
    const res = await createRoute.POST(req);
    assert.equal(res.status, 201);
    const body = (await res.json()) as Record<string, unknown>;
    const order = body.order as Record<string, unknown>;

    assert.equal(body.success, true);
    assert.equal(body.registration_mode, "trial_30d");
    assert.equal(body.plan_tier, "starter");
    assert.equal(body.billing_cycle, "monthly");
    assert.equal(body.billing_status, "trial");
    assert.equal(body.payment_method, "none");
    assert.equal(body.payment_reference, null);
    assert.equal(typeof body.trial_ends_at, "string");
    assert.equal(order.status, "LICENSE_ISSUED");
    assert.equal(order.amount, 0);
    assert.equal(order.validityDays, 30);
    assert.equal(issued.some((x) => x.slug === "alnajm-trial" && x.validityDays === 30), true);
  });

  it("registers paid_permanent with Kuraimi, annual cycle normalized to yearly, SAR, and payment_reference", async () => {
    const req = new NextRequest("https://trading-ye.online/api/public/subscriptions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "dual-paid-kuraimi-001",
      },
      body: JSON.stringify({
        registration_mode: "paid_permanent",
        plan_tier: "pro",
        billing_cycle: "annual",
        default_currency: "SAR",
        payment_method: "kuraimi",
        payment_reference: "KRM-TY-9901",
        companyName: "مؤسسة البدر التجارية",
        preferredSlug: "albadr-paid",
        contactEmail: "badr@example.ye",
        adminName: "بدر السقاف",
      }),
    });
    const res = await createRoute.POST(req);
    assert.equal(res.status, 201);
    const body = (await res.json()) as Record<string, unknown>;
    const order = body.order as Record<string, unknown>;

    assert.equal(body.success, true);
    assert.equal(body.registration_mode, "paid_permanent");
    assert.equal(body.plan_tier, "pro");
    assert.equal(body.billing_cycle, "yearly");
    assert.equal(body.billing_status, "paid_pending_verification");
    assert.equal(body.payment_method, "kuraimi");
    assert.equal(body.payment_reference, "KRM-TY-9901");
    assert.equal(body.trial_ends_at, null);
    assert.equal(body.default_currency, "SAR");
    assert.equal(order.status, "PENDING_VERIFICATION");
    assert.equal(order.amount, 2175);
  });

  it("registers paid_permanent with cash and no reference as active", async () => {
    const req = new NextRequest("https://trading-ye.online/api/public/subscriptions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "dual-paid-cash-001",
      },
      body: JSON.stringify({
        registration_mode: "paid_permanent",
        plan_tier: "enterprise",
        billing_cycle: "monthly",
        default_currency: "USD",
        payment_method: "cash",
        companyName: "مجموعة اليمن الكبرى",
        preferredSlug: "yemen-group-cash",
        contactEmail: "group@example.ye",
        adminName: "طارق العولقي",
      }),
    });
    const res = await createRoute.POST(req);
    assert.equal(res.status, 201);
    const body = (await res.json()) as Record<string, unknown>;
    const order = body.order as Record<string, unknown>;

    assert.equal(body.registration_mode, "paid_permanent");
    assert.equal(body.plan_tier, "enterprise");
    assert.equal(body.billing_cycle, "monthly");
    assert.equal(body.billing_status, "active");
    assert.equal(body.payment_method, "cash");
    assert.equal(body.payment_reference, null);
    assert.equal(body.trial_ends_at, null);
    assert.equal(order.status, "PENDING_PAYMENT");
    assert.equal(order.amount, 115);
  });

  it("replays trial_30d idempotently without issuing a second license", async () => {
    const issuedBefore = issued.length;
    const req1 = new NextRequest("https://trading-ye.online/api/public/subscriptions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "dual-trial-default-001",
      },
      body: JSON.stringify({
        companyName: "شركة النجم للتجارة",
        preferredSlug: "alnajm-trial",
        contactEmail: "owner@alnajm.ye",
        adminName: "أحمد النجم",
      }),
    });
    const res1 = await createRoute.POST(req1);
    assert.equal(res1.status, 200);
    const body1 = (await res1.json()) as Record<string, unknown>;
    const order1 = body1.order as Record<string, unknown>;
    assert.equal(body1.created, false);
    assert.equal(order1.slug, "alnajm-trial");
    assert.equal(typeof body1.accessToken, "string");
    assert.equal(issued.length, issuedBefore);
  });

  it("surfaces proofWarning on duplicate payment_reference and supports POST -> GET -> POST /proof -> GET", async () => {
    const createReq = new NextRequest("https://trading-ye.online/api/public/subscriptions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "dual-paid-dup-ref-001",
      },
      body: JSON.stringify({
        registration_mode: "paid_permanent",
        plan_tier: "starter",
        billing_cycle: "monthly",
        default_currency: "USD",
        payment_method: "bank_transfer",
        payment_reference: "KRM-TY-9901",
        companyName: "شركة الأمانة التجارية",
        preferredSlug: "alamana-paid",
        contactEmail: "amana@example.ye",
        adminName: "خالد الأمانة",
      }),
    });
    const createRes = await createRoute.POST(createReq);
    assert.equal(createRes.status, 201);
    const createBody = (await createRes.json()) as Record<string, unknown>;
    const createdOrder = createBody.order as Record<string, unknown>;
    const orderId = String(createdOrder.id);
    const accessToken = String(createBody.accessToken);

    assert.equal(createdOrder.status, "PENDING_PAYMENT");
    assert.equal(createBody.proofWarningCode, "DUPLICATE_REFERENCE");
    assert.equal(typeof createBody.proofWarning, "string");
    assert.ok(String(createBody.proofWarning).length > 0);

    // Invalid token is rejected with 403
    const badGet = await getRoute.GET(
      new NextRequest(`https://trading-ye.online/api/public/subscriptions/${orderId}?token=0000`),
      { params: Promise.resolve({ orderId }) }
    );
    assert.equal(badGet.status, 403);

    // Valid token returns PENDING_PAYMENT
    const okGet1 = await getRoute.GET(
      new NextRequest(`https://trading-ye.online/api/public/subscriptions/${orderId}?token=${accessToken}`),
      { params: Promise.resolve({ orderId }) }
    );
    assert.equal(okGet1.status, 200);
    const getBody1 = (await okGet1.json()) as { order: Record<string, unknown> };
    assert.equal(getBody1.order.status, "PENDING_PAYMENT");

    // Submit a valid unique transfer reference via /proof
    const proofReq = new NextRequest(`https://trading-ye.online/api/public/subscriptions/${orderId}/proof`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: accessToken,
        reference: "BNK-TY-UNIQUE-7712",
        payerName: "خالد الأمانة",
      }),
    });
    const proofRes = await proofRoute.POST(proofReq, { params: Promise.resolve({ orderId }) });
    assert.equal(proofRes.status, 200);
    const proofBody = (await proofRes.json()) as { order: Record<string, unknown> };
    assert.equal(proofBody.order.status, "PENDING_VERIFICATION");
    assert.equal(proofBody.order.paymentReference, "BNK-TY-UNIQUE-7712");

    // Subsequent GET reflects PENDING_VERIFICATION
    const okGet2 = await getRoute.GET(
      new NextRequest(`https://trading-ye.online/api/public/subscriptions/${orderId}?token=${accessToken}`),
      { params: Promise.resolve({ orderId }) }
    );
    assert.equal(okGet2.status, 200);
    const getBody2 = (await okGet2.json()) as { order: Record<string, unknown> };
    assert.equal(getBody2.order.status, "PENDING_VERIFICATION");
    assert.equal(getBody2.order.paymentReference, "BNK-TY-UNIQUE-7712");
  });
});
