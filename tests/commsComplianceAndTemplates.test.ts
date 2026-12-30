import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import {
  COMMS_SECRET_MASK,
  decryptCommsSecret,
  encryptCommsSecret,
  isMaskedOrBlankSecret,
} from "../src/lib/cms/commsCrypto";
import {
  escapeHtml,
  renderSafeEmailTemplate,
  sanitizeEmailHtml,
} from "../src/lib/cms/emailTemplateEngine";
import {
  CmsValidationError,
  deletePolicyPage,
  toPublicMasterSettings,
  updateMasterSettings,
} from "../src/lib/cms/cmsService";
import { DEFAULT_MASTER_SETTINGS } from "../src/lib/cms/cmsDefaults";
import {
  assertSafeSmtpHost,
  createGatewaySetting,
} from "../src/lib/cms/commsService";
import { resetRateLimitsForTests } from "../src/lib/security/clientIp";
import { GET as commsSettingsGET } from "../src/app/api/control-panel/communications/settings/route";
import { POST as commsTestPOST } from "../src/app/api/control-panel/communications/settings/test/route";
import { GET as commsTemplatesGET } from "../src/app/api/control-panel/communications/templates/route";
import { GET as emailBrandingGET } from "../src/app/api/control-panel/communications/email-branding/route";
import { GET as recoveryGET } from "../src/app/api/control-panel/communications/recovery-channels/route";

test("commsCrypto encrypts/decrypts AES-256-GCM with AAD binding and mask detection", () => {
  const aad = "PLATFORM|platform|SMTP";
  const secret = "s3cr3t-smtp-password!";
  const enc = encryptCommsSecret(secret, aad);
  assert.ok(enc.startsWith("cgw1$"));
  assert.equal(enc.includes(secret), false);
  assert.equal(decryptCommsSecret(enc, aad), secret);
  // Tampered AAD must fail decryption
  assert.equal(decryptCommsSecret(enc, "TENANT|other|SMTP"), null);
  assert.equal(isMaskedOrBlankSecret(undefined), true);
  assert.equal(isMaskedOrBlankSecret(""), true);
  assert.equal(isMaskedOrBlankSecret(COMMS_SECRET_MASK), true);
  assert.equal(isMaskedOrBlankSecret("********"), true);
  assert.equal(isMaskedOrBlankSecret(secret), false);
});

test("emailTemplateEngine prevents SSTI and XSS with strict escaping and sanitization", () => {
  assert.equal(escapeHtml('<script>alert("x")</script>'), "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
  const dirty =
    '<p onclick="alert(1)">Hello</p><script>steal()</script><a href="javascript:alert(2)">click</a><iframe src="https://evil.com"></iframe>';
  const cleaned = sanitizeEmailHtml(dirty);
  assert.equal(/<script/i.test(cleaned), false);
  assert.equal(/onclick=/i.test(cleaned), false);
  assert.equal(/javascript:/i.test(cleaned), false);
  assert.equal(/<iframe/i.test(cleaned), false);

  const rendered = renderSafeEmailTemplate(
    "<p>Hi {{user_name}} — {{constructor.constructor}}</p>",
    { user_name: '<img src=x onerror="alert(1)">' },
    { subject: "Welcome {{user_name}}", dir: "ltr" }
  );
  assert.ok(rendered.bodyHtml.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"));
  assert.equal(rendered.bodyHtml.includes("<img"), false);
  assert.ok(rendered.previewDoc.includes("default-src 'none'"));
});

test("assertSafeSmtpHost blocks private, loopback, link-local, CGNAT, and metadata targets", async () => {
  const blockedHosts = [
    "localhost",
    "127.0.0.1",
    "10.0.0.5",
    "172.16.0.1",
    "192.168.1.10",
    "169.254.169.254",
    "100.64.0.1",
    "::1",
    "metadata.google.internal",
    "evil.internal",
  ];
  for (const h of blockedHosts) {
    await assert.rejects(() => assertSafeSmtpHost(h), /SSRF_BLOCKED/);
  }
  await assert.rejects(
    () =>
      assertSafeSmtpHost("smtp-evil.example.com", async () => [
        { address: "127.0.0.1" },
      ]),
    /SSRF_BLOCKED/
  );
  const ok = await assertSafeSmtpHost("smtp.example.com", async () => [
    { address: "93.184.216.34" },
  ]);
  assert.equal(ok, "smtp.example.com");
});

test("unauthenticated communications admin endpoints return 401/403", async () => {
  resetRateLimitsForTests();
  const reqs = [
    commsSettingsGET(new NextRequest("http://localhost:3010/api/control-panel/communications/settings")),
    commsTestPOST(
      new NextRequest("http://localhost:3010/api/control-panel/communications/settings/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "fake" }),
      })
    ),
    commsTemplatesGET(new NextRequest("http://localhost:3010/api/control-panel/communications/templates")),
    emailBrandingGET(new NextRequest("http://localhost:3010/api/control-panel/communications/email-branding")),
    recoveryGET(new NextRequest("http://localhost:3010/api/control-panel/communications/recovery-channels")),
  ];
  for (const p of reqs) {
    const r = await p;
    assert.ok(r.status === 401 || r.status === 403, `Expected 401/403, got ${r.status}`);
  }
});

test("toPublicMasterSettings omits all internal/admin-only fields", () => {
  const pub = toPublicMasterSettings({
    ...DEFAULT_MASTER_SETTINGS,
    emailHeaderHtml: "<div>SECRET_HEADER</div>",
    emailFooterHtml: "<div>SECRET_FOOTER</div>",
    emailFromNameAr: "Internal AR",
    emailFromNameEn: "Internal EN",
    auditRetentionDays: 730,
    enforceTenantIsolation: true,
    allowTenantCustomDomains: false,
    updatedBy: "superadmin@internal",
    metadata: { internalFlag: true },
  }) as unknown as Record<string, unknown>;

  for (const forbidden of [
    "emailHeaderHtml",
    "emailFooterHtml",
    "emailFromNameAr",
    "emailFromNameEn",
    "auditRetentionDays",
    "enforceTenantIsolation",
    "allowTenantCustomDomains",
    "updatedBy",
    "metadata",
  ]) {
    assert.equal(forbidden in pub, false, `Expected '${forbidden}' to be omitted`);
  }
  assert.equal(pub.platformNameEn, DEFAULT_MASTER_SETTINGS.platformNameEn);
});

test("deletePolicyPage protects core legal slugs privacy and terms", async () => {
  for (const slug of ["privacy", "terms"]) {
    await assert.rejects(
      () => deletePolicyPage(slug),
      (err: unknown) =>
        err instanceof CmsValidationError &&
        err.status === 409 &&
        err.code === "PROTECTED_POLICY_SLUG"
    );
  }
});

test("updateMasterSettings rejects out-of-range auditRetentionDays", async () => {
  await assert.rejects(
    () => updateMasterSettings({ auditRetentionDays: 5 }, "admin@test"),
    (err: unknown) =>
      err instanceof CmsValidationError &&
      err.status === 400 &&
      err.code === "INVALID_AUDIT_RETENTION"
  );
  await assert.rejects(
    () => updateMasterSettings({ auditRetentionDays: 99999 }, "admin@test"),
    (err: unknown) =>
      err instanceof CmsValidationError &&
      err.status === 400 &&
      err.code === "INVALID_AUDIT_RETENTION"
  );
});

test("createGatewaySetting enforces save-time SSRF checks for all SMTP and SMS providers", async () => {
  await assert.rejects(
    () =>
      createGatewaySetting(
        {
          scope: "PLATFORM",
          channel: "SMTP",
          provider: "sendgrid",
          senderIdentity: "noreply@example.com",
          hostOrUrl: "127.0.0.1",
        },
        "admin@test"
      ),
    (err: unknown) =>
      err instanceof CmsValidationError &&
      err.status === 400 &&
      err.code === "SSRF_BLOCKED"
  );

  await assert.rejects(
    () =>
      createGatewaySetting(
        {
          scope: "PLATFORM",
          channel: "SMS",
          provider: "custom_http",
          senderIdentity: "UAS",
          hostOrUrl: "http://127.0.0.1/sms",
        },
        "admin@test"
      ),
    (err: unknown) =>
      err instanceof CmsValidationError &&
      err.status === 400 &&
      err.code === "SSRF_BLOCKED"
  );
});
