import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import {
  PAYMENT_ATTACHMENT_MAX_BYTES,
  applySuggestionsToForm,
  contrastBounds,
  extractPaymentFields,
  findContentBox,
  normalizeOcrText,
  sanitizeAttachmentFileName,
  sniffAttachmentMime,
  stretchValue,
  validatePaymentAttachment,
} from "../src/lib/attachments/paymentAttachment";
import { extractAttachmentText, extractPdfText } from "../src/lib/attachments/paymentOcr";
import {
  AttachmentError,
  getAttachment,
  linkAttachments,
  listOwnerAttachments,
  saveAttachment,
} from "../src/lib/attachments/paymentAttachmentStore";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBP"), Buffer.alloc(32)]);

function makePdf(content: string): Buffer {
  return Buffer.concat([
    Buffer.from("%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\n"),
    zlib.deflateSync(Buffer.from(content)),
    Buffer.from("\nendstream\nendobj\n%%EOF"),
  ]);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ty-att-"));
const saved: Record<string, string | undefined> = {};
function setEnv(k: string, v: string | undefined) {
  if (!(k in saved)) saved[k] = process.env[k];
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}

describe("payment attachment validation & content sniffing", () => {
  it("accepts PNG / JPEG / WebP / PDF and rejects everything else", () => {
    for (const t of ["image/png", "image/jpeg", "image/jpg", "image/webp", "application/pdf"]) {
      assert.equal(validatePaymentAttachment({ type: t, size: 1000 }).ok, true, t);
    }
    for (const t of ["image/gif", "text/html", "application/zip", "", "image/svg+xml"]) {
      const r = validatePaymentAttachment({ type: t, size: 1000 });
      assert.equal(r.ok, false, t);
      if (!r.ok) assert.equal(r.code, "UNSUPPORTED_TYPE");
    }
    const big = validatePaymentAttachment({ type: "application/pdf", size: PAYMENT_ATTACHMENT_MAX_BYTES + 1 });
    assert.equal(big.ok === false && big.code, "TOO_LARGE");
    assert.equal(validatePaymentAttachment({ type: "image/png", size: 0 }).ok, false);
  });

  it("detects real type from magic bytes and sanitizes file names", () => {
    assert.equal(sniffAttachmentMime(PNG), "image/png");
    assert.equal(sniffAttachmentMime(JPEG), "image/jpeg");
    assert.equal(sniffAttachmentMime(WEBP), "image/webp");
    assert.equal(sniffAttachmentMime(makePdf("x")), "application/pdf");
    assert.equal(sniffAttachmentMime(Buffer.from("<html><script>alert(1)</script>")), null);
    assert.equal(sanitizeAttachmentFileName("../../etc/passwd.png", "image/png"), "etc_passwd.png");
    assert.equal(sanitizeAttachmentFileName("إيصال تحويل.JPG", "image/jpeg"), "إيصال_تحويل.jpg");
    assert.equal(sanitizeAttachmentFileName("", "application/pdf"), "payment-proof.pdf");
  });
});

describe("OCR text → payment field suggestions", () => {
  it("extracts reference, sender, amount, currency and date from Arabic receipts (Arabic-Indic digits)", () => {
    const f = extractPaymentFields(
      "إشعار حوالة\nرقم المرجع: JWL-٩٩٨٨٧٧\nاسم المحوّل: علي أحمد الصنعاني\nالمبلغ: ١٢٣,٤٥٠ ريال يمني\nالتاريخ: ٠٤/١٢/٢٠٢٦"
    );
    assert.equal(f.reference, "JWL-998877");
    assert.equal(f.sender, "علي أحمد الصنعاني");
    assert.equal(f.amount, 123450);
    assert.equal(f.currency, "YER");
    assert.equal(f.date, "2026-12-04");
  });

  it("extracts from English receipts across USD / SAR", () => {
    const usd = extractPaymentFields("Reference No: TRX88421\nSender: John Smith\nAmount: USD 580.00\nDate 2026-12-04");
    assert.deepEqual(usd, { reference: "TRX88421", sender: "John Smith", amount: 580, currency: "USD", date: "2026-12-04" });
    const sar = extractPaymentFields("Amount: 2,175.50 SAR");
    assert.equal(sar.amount, 2175.5);
    assert.equal(sar.currency, "SAR");
  });

  it("returns nothing for empty / garbage text and rejects impossible dates", () => {
    assert.deepEqual(extractPaymentFields(""), {});
    assert.deepEqual(extractPaymentFields("lorem ipsum dolor"), {});
    assert.equal(extractPaymentFields("التاريخ 31/02/2026").date, undefined);
    assert.equal(normalizeOcrText("١٢٣٫٥"), "123.5");
  });

  it("never overwrites fields the user edited", () => {
    const values = { reference: "MY-REF", payer: "", amount: "" };
    const res = applySuggestionsToForm(
      values,
      new Set(["reference"]),
      { reference: "OCR-REF", sender: "Ali", amount: 500 },
      { reference: "reference", sender: "payer", amount: "amount" }
    );
    assert.equal(res.values.reference, "MY-REF");
    assert.equal(res.values.payer, "Ali");
    assert.equal(res.values.amount, "500");
    assert.deepEqual(res.applied, ["payer", "amount"]);
    // Empty OCR changes nothing and is not an error.
    const none = applySuggestionsToForm(values, new Set(), {}, { reference: "reference" });
    assert.deepEqual(none.values, values);
    assert.deepEqual(none.applied, []);
  });
});

describe("scan cleanup math (crop + contrast)", () => {
  it("stretches contrast using percentile bounds", () => {
    const luma = new Float32Array(1000).fill(120);
    for (let i = 0; i < 500; i++) luma[i] = 100;
    for (let i = 500; i < 1000; i++) luma[i] = 180;
    const [lo, hi] = contrastBounds(luma);
    assert.ok(lo >= 95 && lo <= 105 && hi >= 175 && hi <= 185);
    assert.equal(stretchValue(lo, lo, hi), 0);
    assert.equal(stretchValue(hi, lo, hi), 255);
    assert.deepEqual(contrastBounds(new Float32Array(100).fill(128)), [0, 255]);
  });

  it("finds the document box on a plain background and skips implausible crops", () => {
    const w = 100, h = 100;
    const bg = new Float32Array(w * h).fill(230);
    for (let y = 20; y < 80; y++) for (let x = 25; x < 75; x++) bg[y * w + x] = (x + y) % 3 === 0 ? 20 : 120;
    const box = findContentBox(bg, w, h);
    assert.ok(box);
    assert.ok(box.x <= 25 && box.y <= 20 && box.x + box.w >= 75 && box.y + box.h >= 80);
    assert.ok(box.w < w && box.h < h);
    assert.equal(findContentBox(new Float32Array(w * h).fill(200), w, h), null);
  });
});

describe("OCR engine (PDF text, injected image transcriber, fail-safe)", () => {
  it("reads embedded PDF text (compressed streams) and suggests fields", async () => {
    const pdf = makePdf("BT (Reference No: PDF-5521) Tj [(Amount: ) -10 (900 SAR)] TJ ET");
    assert.match(extractPdfText(pdf), /Reference No: PDF-5521/);
    const r = await extractAttachmentText({ buffer: pdf, mime: "application/pdf" });
    assert.equal(r.engine, "pdf-text");
    assert.equal(r.fields.reference, "PDF-5521");
    assert.equal(r.fields.amount, 900);
    assert.equal(r.fields.currency, "SAR");
  });

  it("uses the injected vision transcriber for images and merges hint text", async () => {
    const r = await extractAttachmentText({
      buffer: PNG,
      mime: "image/png",
      transcribe: async () => "رقم العملية: ABC12345\nالمبلغ: 580 USD",
      hintText: "Sender: Sara",
    });
    assert.equal(r.engine, "vision");
    assert.equal(r.fields.reference, "ABC12345");
    assert.equal(r.fields.amount, 580);
    assert.equal(r.fields.sender, "Sara");
  });

  it("never throws: transcriber failure or empty output yields empty suggestions", async () => {
    const failing = await extractAttachmentText({
      buffer: PNG,
      mime: "image/png",
      transcribe: async () => {
        throw new Error("model down");
      },
    });
    assert.deepEqual([failing.ok, failing.engine, failing.fields], [false, "none", {}]);
    const empty = await extractAttachmentText({ buffer: PNG, mime: "image/webp", transcribe: async () => "  " });
    assert.equal(empty.ok, false);
    const scannedPdf = await extractAttachmentText({ buffer: makePdf("q 0 0 10 10 re f Q"), mime: "application/pdf" });
    assert.equal(scannedPdf.ok, false);
  });
});

describe("attachment store (persistence, isolation, linking)", () => {
  before(() => setEnv("TRADING_YE_ATTACHMENTS_DIR", path.join(tmp, "att")));

  it("persists with 0600 perms, validates content, and retrieves per tenant", () => {
    const meta = saveAttachment({
      scope: "PAYMENT_VOUCHER", tenantKey: "alpha", ownerId: null,
      fileName: "receipt.png", declaredMime: "image/png", buffer: PNG, uploadedBy: "staff",
    });
    assert.match(meta.id, /^att_[a-f0-9]{16}$/);
    assert.equal(meta.mime, "image/png");
    const file = path.join(tmp, "att", "PAYMENT_VOUCHER", "alpha", `${meta.id}.bin`);
    assert.equal(fs.statSync(file).mode & 0o077, 0);
    assert.ok(getAttachment(meta.id, "PAYMENT_VOUCHER", "alpha")?.buffer.equals(PNG));
    // Tenant and scope isolation
    assert.equal(getAttachment(meta.id, "PAYMENT_VOUCHER", "beta"), null);
    assert.equal(getAttachment(meta.id, "RECEIPT_VOUCHER", "alpha"), null);
    assert.equal(getAttachment("../../etc/passwd", "PAYMENT_VOUCHER", "alpha"), null);
  });

  it("rejects forged content, unsupported types and oversize files", () => {
    const base = { scope: "PAYMENT_VOUCHER" as const, tenantKey: "alpha", fileName: "x", uploadedBy: "s" };
    assert.throws(
      () => saveAttachment({ ...base, declaredMime: "image/png", buffer: Buffer.from("<script>alert(1)</script>") }),
      (e: unknown) => e instanceof AttachmentError && e.code === "CONTENT_MISMATCH"
    );
    assert.throws(
      () => saveAttachment({ ...base, declaredMime: "image/gif", buffer: PNG }),
      (e: unknown) => e instanceof AttachmentError && e.code === "UNSUPPORTED_TYPE"
    );
    assert.throws(
      () => saveAttachment({ ...base, declaredMime: "application/pdf", buffer: Buffer.alloc(PAYMENT_ATTACHMENT_MAX_BYTES + 1, 0x25) }),
      (e: unknown) => e instanceof AttachmentError && e.code === "TOO_LARGE"
    );
  });

  it("links uploads to a voucher, dedupes identical files, and never steals another record's file", () => {
    const up = saveAttachment({
      scope: "RECEIPT_VOUCHER", tenantKey: "alpha", fileName: "a.jpg",
      declaredMime: "image/jpeg", buffer: JPEG, uploadedBy: "s",
    });
    const linked = linkAttachments({ scope: "RECEIPT_VOUCHER", tenantKey: "alpha", ownerId: "RV-INST-201", ids: [up.id] });
    assert.equal(linked.length, 1);
    assert.equal(listOwnerAttachments("RECEIPT_VOUCHER", "alpha", "RV-INST-201").length, 1);
    const stolen = linkAttachments({ scope: "RECEIPT_VOUCHER", tenantKey: "alpha", ownerId: "RV-OTHER-9", ids: [up.id] });
    assert.equal(stolen.length, 0);

    const a = saveAttachment({ scope: "PAYMENT_VOUCHER", tenantKey: "alpha", ownerId: "PV-1001", declaredMime: "image/webp", buffer: WEBP, uploadedBy: "s" });
    const b = saveAttachment({ scope: "PAYMENT_VOUCHER", tenantKey: "alpha", ownerId: "PV-1001", declaredMime: "image/webp", buffer: WEBP, uploadedBy: "s" });
    assert.equal(a.id, b.id);
  });
});

describe("subscription payment-proof attachments & landing create-order extensions", () => {
  const billingDir = path.join(tmp, "billing");
  let sub: typeof import("../src/lib/billing/subscriptionService");
  let createRoute: typeof import("../src/app/api/public/subscriptions/route");
  let attachRoute: typeof import("../src/app/api/public/subscriptions/[orderId]/attachment/route");
  let issued: Record<string, unknown>[] = [];

  before(async () => {
    setEnv("TRADING_YE_BILLING_DIR", billingDir);
    setEnv("TRADING_YE_ATTACHMENTS_DIR", path.join(tmp, "att2"));
    setEnv("GEMINI_API_KEY", ""); // no network OCR in tests
    sub = await import("../src/lib/billing/subscriptionService");
    createRoute = await import("../src/app/api/public/subscriptions/route");
    attachRoute = await import("../src/app/api/public/subscriptions/[orderId]/attachment/route");
    sub.setSubscriptionDepsForTests({
      isSlugTaken: async () => false,
      issueLicense: async (input) => {
        issued.push(input);
        return { licenseId: `LIC-${String(input.slug)}`, slug: String(input.slug), workspaceUrl: "https://x" };
      },
    });
  });
  after(() => {
    sub.setSubscriptionDepsForTests(null);
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function createReq(body: Record<string, unknown>, key: string) {
    return new NextRequest("https://trading-ye.online/api/public/subscriptions", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": key, "x-forwarded-for": `10.0.0.${key.length}` },
      body: JSON.stringify(body),
    });
  }
  function uploadReq(orderId: string, token: string, file: Buffer, type: string, name: string) {
    const form = new FormData();
    form.append("token", token);
    form.append("file", new File([new Uint8Array(file)], name, { type }));
    return new NextRequest(`https://trading-ye.online/api/public/subscriptions/${orderId}/attachment`, {
      method: "POST",
      headers: { "x-forwarded-for": "10.9.9.9", "x-order-token": token },
      body: form,
    });
  }

  const orderBody = {
    plan: "pro", method: "BANK_TRANSFER", currency: "SAR",
    companyName: "Hodeidah Wholesale", adminName: "Omar Ali", contactEmail: "omar@example.com",
  };

  it("creates an order with owner name, SAR price and an initial transfer reference as proof", async () => {
    const res = await createRoute.POST(createReq({ ...orderBody, transferReference: "BNK-445566" }, "key-land-0000001"));
    assert.equal(res.status, 201);
    const data = (await res.json()) as { order: { currency: string; amount: number; status: string }; accessToken: string };
    assert.equal(data.order.currency, "SAR");
    assert.equal(data.order.amount, 2175);
    assert.equal(data.order.status, "PENDING_VERIFICATION");
    assert.equal(JSON.stringify(data).includes("adminPasswordEnc"), false);
  });

  it("stores a chosen password encrypted, never exposes it, and wipes it after issuance", async () => {
    const res = await createRoute.POST(createReq({ ...orderBody, companyName: "Taiz Trading", adminPassword: "S3cret-Pass-99" }, "key-land-0000002"));
    const data = (await res.json()) as { order: { id: string }; accessToken: string };
    assert.equal(JSON.stringify(data).includes("S3cret-Pass-99"), false);
    const stored = fs.readFileSync(path.join(billingDir, "orders.json"), "utf8");
    assert.equal(stored.includes("S3cret-Pass-99"), false);
    assert.equal(stored.includes("adminPasswordEnc"), true);

    issued = [];
    await sub.submitTransferProof(data.order.id, { reference: "BNK-778899" });
    await sub.decideManualPayment(data.order.id, "approve");
    assert.equal(issued.length, 1);
    assert.equal(issued[0].adminPassword, "S3cret-Pass-99");
    assert.equal(issued[0].adminName, "Omar Ali");
    const order = await sub.getSubscriptionOrder(data.order.id);
    assert.equal(order?.adminPasswordEnc, undefined);

    const short = await createRoute.POST(createReq({ ...orderBody, companyName: "Short Pw", adminPassword: "abc" }, "key-land-0000003"));
    assert.equal(short.status, 400);
  });

  it("accepts PDF and image proofs for an order, returns OCR suggestions, and rejects bad tokens/types", async () => {
    const res = await createRoute.POST(createReq({ ...orderBody, companyName: "Aden Traders" }, "key-land-0000004"));
    const { order, accessToken } = (await res.json()) as { order: { id: string }; accessToken: string };

    const pdf = makePdf("BT (Reference No: PDF-7788) Tj (Amount: 2175 SAR) Tj ET");
    const ok = await attachRoute.POST(uploadReq(order.id, accessToken, pdf, "application/pdf", "slip.pdf"), { params: Promise.resolve({ orderId: order.id }) });
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { attachment: { id: string; mime: string }; ocr: { ok: boolean; fields: { reference?: string; amount?: number } } };
    assert.equal(body.attachment.mime, "application/pdf");
    assert.equal(body.ocr.ok, true);
    assert.equal(body.ocr.fields.reference, "PDF-7788");
    assert.equal(body.ocr.fields.amount, 2175);

    // Image proof: no OCR model configured → no suggestions, but still stored and NOT an error.
    const img = await attachRoute.POST(uploadReq(order.id, accessToken, PNG, "image/png", "scan.png"), { params: Promise.resolve({ orderId: order.id }) });
    assert.equal(img.status, 200);
    const imgBody = (await img.json()) as { ocr: { ok: boolean; fields: Record<string, unknown> } };
    assert.equal(imgBody.ocr.ok, false);
    assert.deepEqual(imgBody.ocr.fields, {});

    const stored = await sub.getSubscriptionOrder(order.id);
    assert.equal(stored?.attachments?.length, 2);

    const badToken = await attachRoute.POST(uploadReq(order.id, "0".repeat(64), PNG, "image/png", "x.png"), { params: Promise.resolve({ orderId: order.id }) });
    assert.equal(badToken.status, 403);
    const badType = await attachRoute.POST(uploadReq(order.id, accessToken, PNG, "image/gif", "x.gif"), { params: Promise.resolve({ orderId: order.id }) });
    assert.equal(badType.status, 400);
    const forged = await attachRoute.POST(uploadReq(order.id, accessToken, Buffer.from("<html>"), "image/png", "evil.png"), { params: Promise.resolve({ orderId: order.id }) });
    assert.equal(forged.status, 400);

    // Owner can re-open their file with the token; another id is not found.
    const firstId = stored!.attachments![0].id;
    const get = await attachRoute.GET(
      new NextRequest(`https://trading-ye.online/api/public/subscriptions/${order.id}/attachment?id=${firstId}&token=${accessToken}`),
      { params: Promise.resolve({ orderId: order.id }) }
    );
    assert.equal(get.status, 200);
    assert.equal(get.headers.get("content-type"), "application/pdf");
    assert.equal(get.headers.get("x-content-type-options"), "nosniff");
    const missing = await attachRoute.GET(
      new NextRequest(`https://trading-ye.online/api/public/subscriptions/${order.id}/attachment?id=att_0000000000000000&token=${accessToken}`),
      { params: Promise.resolve({ orderId: order.id }) }
    );
    assert.equal(missing.status, 404);
  });
});

describe("landing subscription UI, currency switching & content hygiene (source-level)", () => {
  const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");
  const signup = read("src/components/SubscriptionSignup.tsx");
  const landingUi = read("src/components/landing/landingUi.tsx");
  const installers = read("src/components/landing/LandingInstallerCards.tsx");
  const field = read("src/components/payments/PaymentAttachmentField.tsx");

  it("offers a USD / SAR / YER switch above three tier cards with limits and features", () => {
    assert.match(landingUi, /CURRENCIES: CurrencyCode\[\] = \["USD", "SAR", "YER"\]/);
    assert.match(signup, /data-testid="subscription-currency-switch"/);
    assert.match(signup, /data-testid="subscription-tier-cards"/);
    assert.match(signup, /data-testid=\{`tier-card-\$\{p\.id\}`\}/);
    assert.match(signup, /p\.prices\[currency\]/);
    for (const plan of ["starter", "pro", "enterprise"]) assert.match(signup, new RegExp(`${plan}: \\{`));
    assert.match(signup, /p\.users/);
    assert.match(signup, /p\.branches/);
  });

  it("formats money per currency with YER having no decimals", async () => {
    const { formatMoney } = await import("../src/components/landing/landingUi");
    assert.equal(formatMoney(130000, "YER"), "130,000");
    assert.equal(formatMoney(240, "USD"), "240.00");
    assert.equal(formatMoney(2175, "SAR"), "2,175.00");
  });

  it("has a two-column activation form + official settlement accounts with one-click copy", () => {
    assert.match(signup, /data-testid="subscription-activation-form"/);
    assert.match(signup, /data-testid="subscription-settlement-accounts"/);
    assert.match(signup, /lg:grid-cols-2/);
    assert.match(signup, /<CopyButton/);
    assert.match(signup, /data-testid="slug-preview"/);
    for (const name of ["companyName", "adminName", "contactPhone", "contactEmail", "passwordMode", "transferReference", "method"]) {
      assert.match(signup, new RegExp(`name="${name}"`), name);
    }
  });

  it("isolates numbers/URLs with bdi and labels every control", () => {
    assert.match(landingUi, /<bdi dir="ltr"/);
    assert.match(signup, /<Bdi/);
    assert.match(installers, /\/downloads\//);
    assert.match(installers, /data-testid=\{`installer-card-\$\{c\.key\}`\}/);
    assert.match(installers, /\.exe/);
    assert.match(installers, /\.apk/);
  });

  it("attachment field supports camera capture, PDF/images, preview and remove", () => {
    assert.match(field, /capture="environment"/);
    assert.match(field, /PAYMENT_ATTACHMENT_ACCEPT/);
    assert.match(field, /aria-label=\{isAr \? "إزالة المرفق" : "Remove attachment"\}/);
    assert.match(field, /cleanupScanImage/);
    assert.match(field, /data-testid="payment-attachment-preview"/);
  });

  it("is wired into subscription proof, client portal, ERP payment & treasury voucher forms", () => {
    for (const rel of [
      "src/components/SubscriptionSignup.tsx",
      "src/components/client-portal/ClientPaymentsSection.tsx",
      "src/components/ProcurementTab.tsx",
      "src/components/tabs/TreasuryTab.tsx",
    ]) {
      const src = read(rel);
      assert.match(src, /<PaymentAttachmentField/, rel);
      assert.match(src, /applySuggestionsToForm/, rel);
    }
  });

  it("introduces no agricultural or venue terms in commercial labels (whole-word check)", () => {
    const banned = ["علاقية", "قات", "قطفة", "حصاد", "مرشة", "مقطوف", "قاعة", "حجز", "مناسبات", "أفراح"];
    const files = [
      signup, landingUi, installers, field,
      read("src/lib/billing/subscriptionPlans.ts"),
      read("src/lib/attachments/paymentAttachment.ts"),
      read("src/lib/attachments/paymentOcr.ts"),
    ];
    for (const src of files) {
      const tokens = src.split(/[^\p{L}\p{N}_]+/u);
      for (const w of banned) assert.equal(tokens.includes(w), false, `banned term: ${w}`);
    }
  });
});
