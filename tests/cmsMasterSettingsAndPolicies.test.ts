import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import {
  isSafeActionUrl,
  isSafeMediaUrl,
  isValidHexColor,
  isValidPolicySlug,
  sanitizePlainText,
} from "../src/lib/security/safeUrl";
import {
  detectRasterImageMagic,
  hasValidRasterImageMagic,
  isSvgPayload,
  isSvgUploadAttempt,
} from "../src/lib/brandingAssets";
import { resetRateLimitsForTests } from "../src/lib/security/clientIp";
import { GET as publicSettingsGET } from "../src/app/api/public/settings/route";
import { GET as publicLandingGET } from "../src/app/api/public/landing/route";
import { GET as publicPoliciesGET } from "../src/app/api/public/policies/route";
import { GET as publicPolicySlugGET } from "../src/app/api/public/policies/[slug]/route";
import { GET as publicBroadcastsGET } from "../src/app/api/public/broadcasts/active/route";
import { GET as cpMasterGET, PUT as cpMasterPUT } from "../src/app/api/control-panel/master-settings/route";
import { POST as cpMasterUploadPOST } from "../src/app/api/control-panel/master-settings/upload/route";
import { GET as cpLandingGET } from "../src/app/api/control-panel/landing/sections/route";
import { GET as cpPoliciesGET } from "../src/app/api/control-panel/policies/route";
import { GET as cpBroadcastsGET } from "../src/app/api/control-panel/broadcasts/route";
import { GET as tenantLogoGET } from "../src/app/api/public/tenant/logo/route";
import { GET as tenantFaviconGET } from "../src/app/api/public/tenant/favicon/route";
import { POST as brandingUploadPOST } from "../src/app/api/system/branding/upload/route";
import { issueSessionToken } from "../src/lib/authSession";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
);
const SVG_PAYLOAD = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  "utf8"
);
const FAKE_PNG = Buffer.from("NOT_A_REAL_PNG_FILE_CONTENT", "utf8");

test("safeUrl helpers strictly validate action URLs, media URLs, hex colors & slugs", () => {
  assert.equal(isSafeActionUrl("https://trading-ye.online/privacy"), true);
  assert.equal(isSafeActionUrl("http://localhost:3010/terms"), true);
  assert.equal(isSafeActionUrl("/privacy"), true);
  assert.equal(isSafeActionUrl("#faq"), true);
  assert.equal(isSafeActionUrl("javascript:alert(1)"), false);
  assert.equal(isSafeActionUrl("vbscript:msgbox(1)"), false);
  assert.equal(isSafeActionUrl("data:text/html,<script>alert(1)</script>"), false);
  assert.equal(isSafeActionUrl("//evil.example/steal"), false);
  assert.equal(isSafeActionUrl("/../etc/passwd"), false);

  assert.equal(isSafeMediaUrl("/uas-logo.png"), true);
  assert.equal(isSafeMediaUrl("https://cdn.trading-ye.online/brand.webp"), true);
  assert.equal(isSafeMediaUrl("data:image/png;base64,iVBORw0KGgo="), true);
  assert.equal(isSafeMediaUrl("/logo.svg"), false);
  assert.equal(isSafeMediaUrl("data:image/svg+xml;base64,PHN2Zz4="), false);
  assert.equal(isSafeMediaUrl("javascript:alert(1)"), false);

  assert.equal(isValidHexColor("#059669"), true);
  assert.equal(isValidHexColor("#fff"), true);
  assert.equal(isValidHexColor("red;background:url(x)"), false);
  assert.equal(isValidPolicySlug("privacy"), true);
  assert.equal(isValidPolicySlug("refund-policy-2026"), true);
  assert.equal(isValidPolicySlug("../admin"), false);
  assert.equal(sanitizePlainText("<b>Hello</b> world"), "Hello world");
});

test("brandingAssets enforces strict magic bytes and blocks SVG payloads", () => {
  assert.equal(detectRasterImageMagic(PNG_1X1)?.ext, "png");
  assert.equal(hasValidRasterImageMagic(PNG_1X1, "png"), true);
  assert.equal(hasValidRasterImageMagic(FAKE_PNG, "png"), false);
  assert.equal(detectRasterImageMagic(FAKE_PNG), null);
  assert.equal(detectRasterImageMagic(SVG_PAYLOAD), null);
  assert.equal(isSvgPayload(SVG_PAYLOAD), true);
  assert.equal(isSvgUploadAttempt("image/svg+xml", "logo.png"), true);
  assert.equal(isSvgUploadAttempt("image/png", "logo.svg"), true);
  assert.equal(isSvgUploadAttempt(null, null, "data:image/svg+xml;base64,PHN2Zz4="), true);
});

test("public CMS API endpoints return 200 bilingual payloads with nosniff", async () => {
  resetRateLimitsForTests();
  const resSettings = await publicSettingsGET(new NextRequest("http://localhost:3010/api/public/settings"));
  assert.equal(resSettings.status, 200);
  assert.equal(resSettings.headers.get("x-content-type-options"), "nosniff");
  const settingsJson = await resSettings.json();
  assert.equal(settingsJson.success, true);
  assert.ok(settingsJson.settings.platformNameAr);

  const resLanding = await publicLandingGET(new NextRequest("http://localhost:3010/api/public/landing?locale=ar"));
  assert.equal(resLanding.status, 200);
  const landingJson = await resLanding.json();
  assert.equal(landingJson.success, true);
  assert.ok(Array.isArray(landingJson.sections));
  assert.ok(landingJson.sections.length > 0);

  const resPolicies = await publicPoliciesGET(new NextRequest("http://localhost:3010/api/public/policies"));
  assert.equal(resPolicies.status, 200);
  const polJson = await resPolicies.json();
  assert.ok(polJson.policies.some((p: { slug: string }) => p.slug === "privacy"));
  assert.ok(polJson.policies.some((p: { slug: string }) => p.slug === "terms"));

  const resPrivacy = await publicPolicySlugGET(
    new NextRequest("http://localhost:3010/api/public/policies/privacy"),
    { params: Promise.resolve({ slug: "privacy" }) }
  );
  assert.equal(resPrivacy.status, 200);
  const privacyJson = await resPrivacy.json();
  assert.equal(privacyJson.policy.slug, "privacy");
  assert.ok(Array.isArray(privacyJson.policy.sections));

  const resBcast = await publicBroadcastsGET(
    new NextRequest("http://localhost:3010/api/public/broadcasts/active")
  );
  assert.equal(resBcast.status, 200);
});

test("public raster logo & favicon serve nosniff, sandbox CSP & same-site CORP", async () => {
  const logoRes = await tenantLogoGET(new NextRequest("http://localhost:3010/api/public/tenant/logo"));
  assert.equal(logoRes.status, 200);
  assert.equal(logoRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(logoRes.headers.get("content-security-policy"), "default-src 'none'; sandbox");
  assert.equal(logoRes.headers.get("cross-origin-resource-policy"), "same-site");

  const favRes = await tenantFaviconGET(new NextRequest("http://localhost:3010/api/public/tenant/favicon"));
  assert.equal(favRes.status, 200);
  assert.equal(favRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(favRes.headers.get("content-security-policy"), "default-src 'none'; sandbox");
  assert.equal(favRes.headers.get("cross-origin-resource-policy"), "same-site");
});

test("unauthenticated control-panel CMS endpoints return 401/403", async () => {
  resetRateLimitsForTests();
  const reqs = [
    cpMasterGET(new NextRequest("http://localhost:3010/api/control-panel/master-settings")),
    cpMasterPUT(
      new NextRequest("http://localhost:3010/api/control-panel/master-settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ platformNameEn: "Hacked" }),
      })
    ),
    cpMasterUploadPOST(
      new NextRequest("http://localhost:3010/api/control-panel/master-settings/upload", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "logo-light", dataUrl: "data:image/svg+xml;base64,PHN2Zz4=" }),
      })
    ),
    cpLandingGET(new NextRequest("http://localhost:3010/api/control-panel/landing/sections")),
    cpPoliciesGET(new NextRequest("http://localhost:3010/api/control-panel/policies")),
    cpBroadcastsGET(new NextRequest("http://localhost:3010/api/control-panel/broadcasts")),
  ];
  for (const p of reqs) {
    const r = await p;
    assert.ok(r.status === 401 || r.status === 403, `Expected 401/403, got ${r.status}`);
  }
});

test("authenticated SVG upload to /api/system/branding/upload is rejected with 415", async () => {
  resetRateLimitsForTests();
  const token = issueSessionToken({
    userId: "cms-test-admin",
    userRole: "SUPER_ADMIN",
    tenantId: "default",
  });
  const fd = new FormData();
  fd.append("kind", "logo");
  fd.append("file", new File([SVG_PAYLOAD], "logo.svg", { type: "image/svg+xml" }));
  const res = await brandingUploadPOST(
    new NextRequest("http://localhost:3010/api/system/branding/upload", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: fd,
    })
  );
  assert.equal(res.status, 415);
  const body = await res.json();
  assert.equal(body.code, "SVG_UPLOAD_DISALLOWED");
});

test("public CMS rate limiting enforces 429 after threshold", async () => {
  resetRateLimitsForTests();
  let lastStatus = 200;
  for (let i = 0; i < 125; i += 1) {
    const r = await publicSettingsGET(
      new NextRequest("http://localhost:3010/api/public/settings", {
        headers: { "x-real-ip": "203.0.113.42" },
      })
    );
    lastStatus = r.status;
    if (lastStatus === 429) break;
  }
  assert.equal(lastStatus, 429);
});
