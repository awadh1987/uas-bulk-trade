import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { canonicalizeLicensePayload, type UasLicensePayload, type UasSignedLicense } from "../src/lib/licensing/licenseSchema";
import { verifyLicenseSignature } from "../src/lib/licensing/verifier";
import { signLicensePayload } from "../src/lib/licensing/licenseSigner";
import { TRADING_YE_LICENSE_PUBLIC_KEY } from "../src/lib/licensing/publicKey";
import {
  derivePublicKeyPem,
  isSigningKeyTrusted,
  assertSafePrivateKeyFile,
} from "../src/lib/licensing/keyring";
import {
  isAdminPortalHost,
  isAdminPortalPathAllowed,
} from "../src/lib/licensing/adminPortalHost";
import { extractSubdomainSlugFromHost, validateTenantSlug } from "../src/lib/tenant/tenantSlug";
import { computeGatewaySignature } from "../src/lib/billing/paymentEngines";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ty-sign-"));
const keyDir = path.join(tmp, "keys");
const ringDir = path.join(tmp, "ring");
fs.mkdirSync(keyDir, { recursive: true, mode: 0o700 });
fs.mkdirSync(ringDir, { recursive: true });

const pair = crypto.generateKeyPairSync("ed25519");
const privPem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const pubPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
const keyPath = path.join(keyDir, "ty.pem");
fs.writeFileSync(keyPath, privPem, { mode: 0o600 });
fs.writeFileSync(path.join(ringDir, "ty.pem"), pubPem);

const BASE: UasLicensePayload = {
  license_id: "UAS-TY-TEST-1",
  customer_name: "Trading Co",
  company_name: "Trading Co",
  hwid: "*",
  allowed_modes: ["cloud"],
  max_branches: 1,
  max_lan_seats: 2,
  issued_at: "2026-01-01T00:00:00.000Z",
  expires_at: "2027-01-01T00:00:00.000Z",
  tenant_slug: "tradingco",
  tenant_url: "https://tradingco.trading-ye.online",
  name_ar: "شركة تجارة",
  name_en: "Trading Co",
};

const saved: Record<string, string | undefined> = {};
function setEnv(k: string, v: string | undefined) {
  if (!(k in saved)) saved[k] = process.env[k];
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}

describe("trading-ye isolated Ed25519 signing & keyring", () => {
  before(() => {
    setEnv("TRADING_YE_LICENSE_PRIVATE_KEY_PATH", keyPath);
    setEnv("UAS_LICENSE_PUBLIC_KEYRING_DIR", ringDir);
    setEnv("UAS_LICENSE_PRIVATE_KEY_PEM", undefined);
  });
  after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("signs with the isolated key and verifies through the keyring", () => {
    const signed = signLicensePayload(BASE);
    assert.equal(verifyLicenseSignature(signed), true);
    const tampered: UasSignedLicense = { ...signed, max_branches: 99 };
    assert.equal(verifyLicenseSignature(tampered), false);
  });

  it("rejects signatures from keys outside the keyring", () => {
    const rogue = crypto.generateKeyPairSync("ed25519");
    const sig = crypto
      .sign(null, Buffer.from(canonicalizeLicensePayload(BASE), "utf8"), rogue.privateKey)
      .toString("base64");
    assert.equal(verifyLicenseSignature({ ...BASE, signature: sig }), false);
  });

  it("still verifies against an explicit exclusive key and ignores the keyring", () => {
    const signed = signLicensePayload(BASE);
    assert.equal(verifyLicenseSignature(signed, pubPem), true);
    const other = crypto.generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
    assert.equal(verifyLicenseSignature(signed, other), false);
  });

  it("refuses group/world-readable keys and keys inside public/", () => {
    const loose = path.join(keyDir, "loose.pem");
    fs.writeFileSync(loose, privPem, { mode: 0o644 });
    fs.chmodSync(loose, 0o644);
    assert.throws(() => assertSafePrivateKeyFile(loose), /0600/);
    const pubDir = path.join(tmp, "public");
    fs.mkdirSync(pubDir, { recursive: true });
    const inPublic = path.join(pubDir, "k.pem");
    fs.writeFileSync(inPublic, privPem, { mode: 0o600 });
    assert.throws(() => assertSafePrivateKeyFile(inPublic), /web-served/);
  });

  it("refuses to sign with an untrusted key", () => {
    const rogueKey = crypto.generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    assert.equal(isSigningKeyTrusted(rogueKey), false);
    assert.equal(isSigningKeyTrusted(privPem), true);
  });

  it("deployed trading-ye key (when present) matches the committed public key", () => {
    const deployed = path.join(process.cwd(), "keys", "trading-ye-ed25519.pem");
    if (!fs.existsSync(deployed)) return;
    assert.equal(
      derivePublicKeyPem(fs.readFileSync(deployed, "utf8")).trim(),
      TRADING_YE_LICENSE_PUBLIC_KEY.trim()
    );
  });
});

describe("admin portal host & role isolation", () => {
  it("recognizes only adminportal.<root> hosts", () => {
    assert.equal(isAdminPortalHost("adminportal.trading-ye.online"), true);
    assert.equal(isAdminPortalHost("ADMINPORTAL.trading-ye.online:443"), true);
    assert.equal(isAdminPortalHost("trading-ye.online"), false);
    assert.equal(isAdminPortalHost("alnsyry.trading-ye.online"), false);
    assert.equal(isAdminPortalHost("adminportal.evil.com"), false);
    assert.equal(isAdminPortalHost("x.adminportal.trading-ye.online"), false);
  });

  it("never treats adminportal as a tenant workspace slug", () => {
    assert.equal(extractSubdomainSlugFromHost("adminportal.trading-ye.online"), null);
    assert.equal(validateTenantSlug("adminportal").valid, false);
    assert.equal(extractSubdomainSlugFromHost("alnsyry.trading-ye.online"), "alnsyry");
  });

  it("only exposes admin/auth surfaces on the admin portal host", () => {
    assert.equal(isAdminPortalPathAllowed("/control-panel"), true);
    assert.equal(isAdminPortalPathAllowed("/api/superadmin/licenses"), true);
    assert.equal(isAdminPortalPathAllowed("/api/auth/login"), true);
    assert.equal(isAdminPortalPathAllowed("/api/sales/invoices"), false);
    assert.equal(isAdminPortalPathAllowed("/portal"), false);
    assert.equal(isAdminPortalPathAllowed("/control-panelx"), false);
  });

  it("enforcement rejects apex host; tenant host and anonymous callers are denied", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ty-admin-"));
    setEnv("UAS_DATA_DIR", dataDir);
    setEnv("UAS_ADMIN_PORTAL_ENFORCE", "1");
    try {
      const { requireSuperadminRootAuth } = await import("../src/lib/licensing/superadminLicenseService");
      const mk = (host: string) =>
        new NextRequest("http://127.0.0.1:3010/api/superadmin/licenses", {
          headers: { "x-forwarded-host": host },
        });

      const apex = await requireSuperadminRootAuth(mk("trading-ye.online"));
      assert.equal(apex.ok, false);
      if (!apex.ok) assert.equal(apex.response.status, 403);

      const tenant = await requireSuperadminRootAuth(mk("alnsyry.trading-ye.online"));
      assert.equal(tenant.ok, false);
      if (!tenant.ok) assert.equal(tenant.response.status, 403);

      const anon = await requireSuperadminRootAuth(mk("adminportal.trading-ye.online"));
      assert.equal(anon.ok, false);
      if (!anon.ok) assert.equal(anon.response.status, 401);

      const gov = path.join(dataDir, "control-panel", "governance.json");
      const state = JSON.parse(fs.readFileSync(gov, "utf8")) as { auditLogs: { actionType: string }[] };
      assert.ok(state.auditLogs.some((a) => a.actionType === "ADMIN_PORTAL_ACCESS_DENIED"));
    } finally {
      setEnv("UAS_ADMIN_PORTAL_ENFORCE", undefined);
      setEnv("UAS_DATA_DIR", undefined);
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("payment-to-license issuance is idempotent", () => {
  const billingDir = fs.mkdtempSync(path.join(os.tmpdir(), "ty-bill-"));
  const secret = "test-gateway-secret-0123456789";
  let issueCalls = 0;
  let mod: typeof import("../src/lib/billing/subscriptionService");

  before(async () => {
    setEnv("TRADING_YE_BILLING_DIR", billingDir);
    setEnv("TRADING_YE_GATEWAY_WEBHOOK_SECRET", secret);
    setEnv("TRADING_YE_GATEWAY_CHECKOUT_URL", "https://pay.example.com/checkout");
    mod = await import("../src/lib/billing/subscriptionService");
    mod.setSubscriptionDepsForTests({
      isSlugTaken: async (slug) => slug === "taken-co",
      issueLicense: async (input) => {
        issueCalls++;
        await new Promise((r) => setTimeout(r, 20));
        return {
          licenseId: `LIC-${String(input.slug)}`,
          slug: String(input.slug),
          workspaceUrl: `https://${String(input.slug)}.trading-ye.online`,
        };
      },
    });
  });
  after(() => {
    mod.setSubscriptionDepsForTests(null);
    fs.rmSync(billingDir, { recursive: true, force: true });
  });

  const base = {
    plan: "starter",
    companyName: "Sana'a Trading Co",
    contactEmail: "owner@example.com",
  };

  it("replays the same idempotency key to the same order/token and avoids slug collisions", async () => {
    const a = await mod.createSubscriptionOrder({ ...base, idempotencyKey: "key-aaaaaaaa-1", method: "BANK_TRANSFER" });
    const b = await mod.createSubscriptionOrder({ ...base, idempotencyKey: "key-aaaaaaaa-1", method: "BANK_TRANSFER" });
    assert.equal(a.created, true);
    assert.equal(b.created, false);
    assert.equal(a.order.id, b.order.id);
    assert.equal(a.accessToken, b.accessToken);
    assert.equal(mod.verifyOrderAccessToken(a.order.id, a.accessToken), true);
    assert.equal(mod.verifyOrderAccessToken(a.order.id, "0".repeat(64)), false);

    await assert.rejects(
      mod.createSubscriptionOrder({ ...base, idempotencyKey: "key-aaaaaaaa-2", method: "BANK_TRANSFER", preferredSlug: "taken-co" }),
      /already taken/
    );
    await assert.rejects(
      mod.createSubscriptionOrder({ ...base, idempotencyKey: "key-aaaaaaaa-3", method: "BANK_TRANSFER", preferredSlug: a.order.slug }),
      /already taken/
    );
  });

  it("manual transfer: proof → admin approval issues exactly one license even when raced", async () => {
    issueCalls = 0;
    const { order } = await mod.createSubscriptionOrder({ ...base, companyName: "Manual Co", idempotencyKey: "key-manual-001", method: "WALLET_TRANSFER" });
    await assert.rejects(mod.decideManualPayment(order.id, "approve"), /No transfer proof/);
    const withProof = await mod.submitTransferProof(order.id, { reference: "WLT-998877", payerName: "Ali" });
    assert.equal(withProof.status, "PENDING_VERIFICATION");
    const results = await Promise.all([
      mod.decideManualPayment(order.id, "approve"),
      mod.decideManualPayment(order.id, "approve"),
      mod.decideManualPayment(order.id, "approve"),
    ]);
    assert.equal(issueCalls, 1);
    for (const r of results) {
      assert.equal(r.status, "LICENSE_ISSUED");
      assert.equal(r.licenseId, results[0].licenseId);
    }
    assert.ok(results[0].receiptNo?.startsWith("RCP-"));
    await assert.rejects(mod.decideManualPayment(order.id, "reject"), /already paid/);
  });

  it("rejects duplicate transfer references across orders", async () => {
    const { order } = await mod.createSubscriptionOrder({ ...base, companyName: "Dup Co", idempotencyKey: "key-dup-0001", method: "BANK_TRANSFER" });
    await assert.rejects(mod.submitTransferProof(order.id, { reference: "wlt-998877" }), /already used/);
  });

  it("gateway webhook: bad signature rejected; duplicate events processed once", async () => {
    issueCalls = 0;
    const { order } = await mod.createSubscriptionOrder({ ...base, companyName: "Card Co", idempotencyKey: "key-card-0001", method: "CARD_GATEWAY" });
    assert.ok(order.checkoutUrl?.startsWith("https://pay.example.com/checkout"));

    const body = JSON.stringify({ eventId: "evt_1", orderId: order.id, status: "succeeded", amount: order.amount, currency: order.currency });
    const bad = await mod.handleGatewayWebhook(body, "sha256=" + "a".repeat(64));
    assert.equal(bad.ok, false);

    const sig = `sha256=${computeGatewaySignature(body, secret)}`;
    const [r1, r2] = await Promise.all([mod.handleGatewayWebhook(body, sig), mod.handleGatewayWebhook(body, sig)]);
    assert.equal(r1.ok && r2.ok, true);
    assert.equal(issueCalls, 1);
    const final = await mod.getSubscriptionOrder(order.id);
    assert.equal(final?.status, "LICENSE_ISSUED");

    const replay = await mod.handleGatewayWebhook(body, sig);
    assert.equal(replay.ok && replay.duplicate, true);
    assert.equal(issueCalls, 1);
  });

  it("gateway webhook: underpayment does not issue a license", async () => {
    issueCalls = 0;
    const { order } = await mod.createSubscriptionOrder({ ...base, companyName: "Short Co", idempotencyKey: "key-short-001", method: "CARD_GATEWAY" });
    const body = JSON.stringify({ eventId: "evt_short", orderId: order.id, status: "succeeded", amount: 1, currency: order.currency });
    const res = await mod.handleGatewayWebhook(body, `sha256=${computeGatewaySignature(body, secret)}`);
    assert.equal(res.ok && res.order.status, "FAILED");
    assert.equal(issueCalls, 0);
  });
});
