import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import {
  isAdminPortalPathAllowed,
} from "../src/lib/licensing/adminPortalHost";
import { proxy } from "../src/proxy";
import {
  DEFAULT_PLANS,
  planPriceFor,
  normalizeBillingCycle,
} from "../src/lib/billing/subscriptionPlans";
import {
  defaultPricingConfig,
  getPricingConfig,
  savePricingConfig,
  summarizePricingChange,
} from "../src/lib/billing/pricingStore";
import {
  INITIAL_PROCESSING_STATE,
  PROCESSING_CYCLES,
  PROCESSING_CYCLE_MS,
  PROCESSING_FADE_MS,
  PROCESSING_MAX_VISIBLE_MS,
  PROCESSING_NAV_MAX_MS,
  PROCESSING_SHOW_DELAY_MS,
  cycleNumber,
  isInternalNavigation,
  reduceProcessing,
  segmentOpacity,
  stepForElapsed,
  type ProcessingEvent,
} from "../src/lib/processing/processingOverlayCore";
import { TradingYeProcessingOverlay } from "../src/components/processing/TradingYeProcessingOverlay";
import { parseDatabaseName } from "../src/lib/controlPanel/platformBackups";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ty-console-"));
const saved: Record<string, string | undefined> = {};
function setEnv(k: string, v: string | undefined) {
  if (!(k in saved)) saved[k] = process.env[k];
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}
// Lazy Prisma client only: handlers under test authenticate before any query, nothing connects (port 1).
if (!/^postgres(ql)?:\/\//.test(process.env.DATABASE_URL || "")) {
  setEnv("DATABASE_URL", "postgresql://test:test@127.0.0.1:1/ty_console_test");
}
after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("/api/licensing/status & activation on adminportal", () => {
  it("allows licensing status/activation and profile routes on the admin host, nothing else", () => {
    for (const p of ["/api/licensing/status", "/api/licensing/activate", "/api/users/me/profile", "/api/users/me/password", "/api/public/avatar/x/y.png"]) {
      assert.equal(isAdminPortalPathAllowed(p), true, p);
    }
    for (const p of ["/api/licensing/verify-key", "/api/licensing/seats", "/api/users/me/other", "/api/sales/invoices", "/api/licensing/statusx"]) {
      assert.equal(isAdminPortalPathAllowed(p), false, p);
    }
  });

  it("proxy lets /api/licensing/status through on adminportal instead of returning 404", () => {
    const mk = (pathName: string) =>
      new NextRequest(`https://adminportal.trading-ye.online${pathName}`, {
        headers: { host: "adminportal.trading-ye.online", "x-forwarded-host": "adminportal.trading-ye.online" },
      });
    const ok = proxy(mk("/api/licensing/status"));
    assert.notEqual(ok.status, 404);
    assert.equal(ok.headers.get("x-middleware-next"), "1");
    const blocked = proxy(mk("/api/sales/invoices"));
    assert.equal(blocked.status, 404);
  });

  it("route handlers require a platform super-admin session on the admin host (401, not 404)", async () => {
    const { GET } = await import("../src/app/api/licensing/status/route");
    const { POST } = await import("../src/app/api/licensing/activate/route");
    const headers = { host: "adminportal.trading-ye.online", "x-forwarded-host": "adminportal.trading-ye.online" };
    const status = await GET(new NextRequest("https://adminportal.trading-ye.online/api/licensing/status", { headers }));
    assert.equal(status.status, 401);
    const activate = await POST(
      new NextRequest("https://adminportal.trading-ye.online/api/licensing/activate", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ activationKey: "UASKEY-x" }),
      })
    );
    assert.equal(activate.status, 401);
  });

  it("control panel client calls the licensing endpoints with a leading slash", () => {
    const src = read("src/components/PlatformControlPanel.tsx");
    assert.match(src, /"\/api\/licensing\/status"/);
    assert.match(src, /"\/api\/licensing\/activate"/);
  });
});

describe("monthly (30-day) vs annual (365-day) subscriptions in USD / SAR / YER", () => {
  const billingDir = path.join(tmp, "billing");
  let sub: typeof import("../src/lib/billing/subscriptionService");
  let createRoute: typeof import("../src/app/api/public/subscriptions/route");
  let issued: Record<string, unknown>[] = [];

  before(async () => {
    setEnv("TRADING_YE_BILLING_DIR", billingDir);
    setEnv("TRADING_YE_ATTACHMENTS_DIR", path.join(tmp, "att"));
    sub = await import("../src/lib/billing/subscriptionService");
    createRoute = await import("../src/app/api/public/subscriptions/route");
    sub.setSubscriptionDepsForTests({
      isSlugTaken: async () => false,
      issueLicense: async (input) => {
        issued.push(input);
        return { licenseId: `LIC-${String(input.slug)}`, slug: String(input.slug), workspaceUrl: "https://x" };
      },
    });
  });
  after(() => sub.setSubscriptionDepsForTests(null));

  const base = { plan: "pro", method: "BANK_TRANSFER", companyName: "Cycle Co", contactEmail: "c@example.com" };

  it("ships default monthly prices and 30/365-day validity", () => {
    const pro = DEFAULT_PLANS.find((p) => p.id === "pro")!;
    assert.deepEqual(pro.monthlyPrices, { USD: 58, SAR: 218, YER: 31500 });
    assert.equal(planPriceFor(pro, "MONTHLY", "SAR").validityDays, 30);
    assert.equal(planPriceFor(pro, "ANNUAL", "SAR").validityDays, 365);
    assert.equal(planPriceFor(pro, "ANNUAL", "YER").amount, 315000);
    assert.equal(normalizeBillingCycle("monthly"), "MONTHLY");
    assert.equal(normalizeBillingCycle("weekly"), "ANNUAL");
  });

  it("prices each cycle and currency correctly and fixes validity on the order", async () => {
    const expected = {
      MONTHLY: { USD: [58, 30], SAR: [218, 30], YER: [31500, 30] },
      ANNUAL: { USD: [580, 365], SAR: [2175, 365], YER: [315000, 365] },
    } as const;
    let n = 0;
    for (const cycle of ["MONTHLY", "ANNUAL"] as const) {
      for (const cur of ["USD", "SAR", "YER"] as const) {
        const { order } = await sub.createSubscriptionOrder({
          ...base, companyName: `Cycle ${cycle} ${cur}`, idempotencyKey: `key-cycle-${String(++n).padStart(6, "0")}`,
          currency: cur, billingCycle: cycle,
        });
        assert.equal(order.billingCycle, cycle);
        assert.equal(order.amount, expected[cycle][cur][0], `${cycle}/${cur}`);
        assert.equal(order.validityDays, expected[cycle][cur][1], `${cycle}/${cur}`);
      }
    }
    await assert.rejects(
      sub.createSubscriptionOrder({ ...base, idempotencyKey: "key-cycle-bad-001", billingCycle: "WEEKLY" }),
      /MONTHLY or ANNUAL/
    );
    const dflt = await sub.createSubscriptionOrder({ ...base, companyName: "Default Cycle", idempotencyKey: "key-cycle-dflt-01" });
    assert.equal(dflt.order.billingCycle, "ANNUAL");
  });

  it("issues licenses with 30 days (monthly) or 365 days (annual)", async () => {
    issued = [];
    for (const [cycle, days, key] of [["MONTHLY", 30, "key-issue-m-0001"], ["ANNUAL", 365, "key-issue-a-0001"]] as const) {
      const { order } = await sub.createSubscriptionOrder({ ...base, companyName: `Issue ${cycle}`, idempotencyKey: key, billingCycle: cycle, currency: "SAR" });
      await sub.submitTransferProof(order.id, { reference: `REF-${cycle}-9911` });
      const done = await sub.decideManualPayment(order.id, "approve");
      assert.equal(done.status, "LICENSE_ISSUED");
      assert.equal(issued.at(-1)?.validityDays, days, cycle);
    }
  });

  it("the public create API honours billingCycle and exposes monthly prices", async () => {
    const res = await createRoute.POST(
      new NextRequest("https://trading-ye.online/api/public/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "key-api-cycle-0001", "x-forwarded-for": "10.1.1.1" },
        body: JSON.stringify({ ...base, companyName: "Api Monthly", billingCycle: "MONTHLY", currency: "YER" }),
      })
    );
    const data = (await res.json()) as { order: { billingCycle: string; amount: number; validityDays: number } };
    assert.equal(res.status, 201);
    assert.deepEqual([data.order.billingCycle, data.order.amount, data.order.validityDays], ["MONTHLY", 31500, 30]);
    const list = (await (await createRoute.GET()).json()) as { billingCycles: string[]; plans: Array<{ monthlyPrices: Record<string, number> }> };
    assert.deepEqual(list.billingCycles, ["MONTHLY", "ANNUAL"]);
    assert.equal(list.plans[0].monthlyPrices.USD, 24);
  });

  it("loads legacy pricing.json (no monthly fields) and lets admins edit monthly prices", () => {
    const legacy = defaultPricingConfig() as unknown as { plans: Array<Record<string, unknown>> };
    for (const p of legacy.plans) {
      delete p.monthlyPrices;
      delete p.monthlyValidityDays;
    }
    (legacy.plans[0].prices as Record<string, number>).USD = 777;
    fs.writeFileSync(path.join(billingDir, "pricing.json"), JSON.stringify(legacy));
    const loaded = getPricingConfig();
    assert.equal(loaded.plans[0].prices.USD, 777);
    assert.equal(loaded.plans[0].monthlyPrices.USD, 24);
    assert.equal(loaded.plans[0].monthlyValidityDays, 30);

    const edited = getPricingConfig();
    edited.plans[1].monthlyPrices.SAR = 250;
    edited.plans[1].monthlyValidityDays = 31;
    const { previous, next } = savePricingConfig(edited, "admin@trading-ye.online");
    const summary = summarizePricingChange(previous, next);
    assert.match(summary, /pro monthly SAR: 218→250/);
    assert.match(summary, /pro monthly validity: 30→31/);
    assert.throws(() => {
      const bad = getPricingConfig();
      bad.plans[0].monthlyPrices.YER = 0;
      savePricingConfig(bad, "x");
    }, /Monthly price/);
  });
});

describe("landing page: official apps at the bottom, paths unchanged", () => {
  const landing = read("src/components/LandingPage.tsx");

  it("renders LandingInstallerCards after subscription/corporate sections, just above the footer", () => {
    const iSignup = landing.indexOf("<SubscriptionSignup");
    const iCorp = landing.indexOf("Corporate Information Section");
    const iInstall = landing.indexOf("<LandingInstallerCards");
    const iMainEnd = landing.indexOf("</main>");
    const iFooter = landing.indexOf("<footer");
    assert.ok(iSignup > 0 && iCorp > 0 && iInstall > 0);
    assert.ok(iInstall > iSignup && iInstall > iCorp, "installers must come after subscription and corporate sections");
    assert.ok(iInstall < iMainEnd && iMainEnd < iFooter, "installers must be the last block before the footer");
    assert.equal(landing.split("<LandingInstallerCards").length - 1, 1);
  });

  it("keeps /downloads/ paths and the package publisher contract intact", () => {
    const cards = read("src/components/landing/LandingInstallerCards.tsx");
    assert.match(cards, /\/downloads\/UAS-Setup-Win64\.exe/);
    assert.match(cards, /\/downloads\/UAS-Mobile-Release-trading-ye\.apk/);
    const publisher = read("scripts/build-trading-ye-packages.mjs");
    for (const needle of ["UAS-Setup-Win64.exe", "UAS-Mobile-Release-trading-ye.apk", "version.json"]) {
      assert.ok(publisher.includes(needle), needle);
    }
  });
});

describe("enriched control panel: APIs and sections", () => {
  before(() => {
    setEnv("TRADING_YE_BILLING_DIR", path.join(tmp, "billing2"));
  });

  it("parses the database name without exposing credentials", () => {
    assert.equal(parseDatabaseName("postgresql://user:s3cret@127.0.0.1:5432/trading_ye_prod?schema=public"), "trading_ye_prod");
    assert.equal(parseDatabaseName("file:./dev.db"), null);
    assert.equal(parseDatabaseName(""), null);
  });

  it("creates a 0600 platform snapshot excluding secrets, and prunes to the retention limit", async () => {
    const dataDir = path.join(tmp, "data");
    fs.mkdirSync(path.join(dataDir, "licenses", "acme"), { recursive: true });
    fs.mkdirSync(path.join(dataDir, "billing"), { recursive: true });
    fs.mkdirSync(path.join(dataDir, "payment-attachments"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "licenses", "acme", "acme.uas"), "{}");
    fs.writeFileSync(path.join(dataDir, "billing", "orders.json"), "[]");
    fs.writeFileSync(path.join(dataDir, "billing", ".secret"), "TOP-SECRET-VALUE");
    fs.writeFileSync(path.join(dataDir, "payment-attachments", "x.bin"), "proof");
    setEnv("UAS_DATA_DIR", dataDir);
    setEnv("DATABASE_URL", "postgresql://u:p@127.0.0.1:5432/trading_ye_prod");

    const { createPlatformDataSnapshot, getPlatformBackupStatus, PLATFORM_SNAPSHOT_RETENTION } = await import("../src/lib/controlPanel/platformBackups");
    const backupDir = path.join(dataDir, "platform-backups");
    fs.mkdirSync(backupDir, { recursive: true });
    for (let i = 1; i <= 11; i++) {
      const f = path.join(backupDir, `ty-data-2020010${i % 9 + 1}T0000${String(i).padStart(2, "0")}Z.tar.gz`);
      fs.writeFileSync(f, "old");
      const t = new Date(Date.now() - (30 - i) * 86400_000);
      fs.utimesSync(f, t, t);
    }

    const snap = await createPlatformDataSnapshot();
    const file = path.join(backupDir, snap.fileName);
    assert.equal(fs.statSync(file).mode & 0o077, 0);
    const listing = execFileSync("tar", ["-tzf", file]).toString();
    assert.match(listing, /licenses\/acme\/acme\.uas/);
    assert.match(listing, /billing\/orders\.json/);
    assert.equal(listing.includes(".secret"), false);
    assert.equal(listing.includes("payment-attachments"), false);

    const status = getPlatformBackupStatus();
    assert.equal(status.snapshots.length, PLATFORM_SNAPSHOT_RETENTION);
    assert.equal(status.snapshots[0].fileName, snap.fileName);
    assert.equal(status.databaseName, "trading_ye_prod");
    assert.equal(status.isolatedProductionDb, true);
    assert.equal(JSON.stringify(status).includes("p@127"), false);
  });

  it("computes billing KPIs: revenue per currency, pending approvals, overrides", async () => {
    const sub = await import("../src/lib/billing/subscriptionService");
    const { getPlatformBillingOverview } = await import("../src/lib/controlPanel/platformOverview");
    sub.setSubscriptionDepsForTests({
      isSlugTaken: async () => false,
      issueLicense: async (i) => ({ licenseId: `L-${String(i.slug)}`, slug: String(i.slug), workspaceUrl: "x" }),
    });
    try {
      const mk = async (name: string, key: string, currency: "USD" | "SAR" | "YER", cycle: "MONTHLY" | "ANNUAL", approve: boolean) => {
        const { order } = await sub.createSubscriptionOrder({ plan: "starter", method: "BANK_TRANSFER", companyName: name, contactEmail: "k@example.com", idempotencyKey: key, currency, billingCycle: cycle });
        await sub.submitTransferProof(order.id, { reference: `REF-${key}` });
        if (approve) await sub.decideManualPayment(order.id, "approve");
      };
      await mk("Kpi One", "key-kpi-000001", "USD", "ANNUAL", true);
      await mk("Kpi Two", "key-kpi-000002", "SAR", "MONTHLY", true);
      await mk("Kpi Three", "key-kpi-000003", "YER", "ANNUAL", false);
      const overview = await getPlatformBillingOverview();
      assert.equal(overview.pendingApprovals, 1);
      assert.equal(overview.paidOrders, 2);
      assert.equal(overview.revenueByCurrency.USD, 240);
      assert.equal(overview.revenueByCurrency.SAR, 90);
      assert.equal(overview.revenueByCurrency.YER, 0);
      assert.ok(overview.revenueUsdEquivalent > 240 && overview.revenueUsdEquivalent < 270);
    } finally {
      sub.setSubscriptionDepsForTests(null);
    }
  });

  it("new control-panel APIs reject anonymous callers with 401 on the admin host", async () => {
    const headers = { host: "adminportal.trading-ye.online", "x-forwarded-host": "adminportal.trading-ye.online" };
    const req = (p: string, method = "GET") => new NextRequest(`https://adminportal.trading-ye.online${p}`, { method, headers });
    const overview = await import("../src/app/api/control-panel/overview/route");
    const users = await import("../src/app/api/control-panel/users/route");
    const backups = await import("../src/app/api/control-panel/backups/route");
    assert.equal((await overview.GET(req("/api/control-panel/overview"))).status, 401);
    assert.equal((await users.GET(req("/api/control-panel/users"))).status, 401);
    assert.equal((await backups.GET(req("/api/control-panel/backups"))).status, 401);
    assert.equal((await backups.POST(req("/api/control-panel/backups", "POST"))).status, 401);
  });

  it("console shell offers every section, KPI card, sidebar toggle and top-bar control", () => {
    const shell = read("src/components/control-panel/PlatformConsoleShell.tsx");
    for (const id of ["overview", "workspaces", "governance", "users", "billing", "generator", "license", "backups", "audit", "profile"]) {
      assert.match(shell, new RegExp(`id: "${id}"`), id);
    }
    for (const t of ["kpi-active-tenants", "kpi-revenue", "kpi-devices", "kpi-pending", "console-lang-toggle", "console-sign-out", "console-quick-generator", "console-theme-switcher"]) {
      assert.ok(shell.includes(t), t);
    }
    assert.match(shell, /aria-expanded=\{!collapsed\}/);
    assert.match(shell, /ThemeSwitcherControl/);
    const page = read("src/app/control-panel/page.tsx");
    assert.match(page, /<PlatformConsoleShell/);
    assert.match(page, /\/api\/auth\/logout/);
  });

  it("profile & security section covers photo, name, phone, email, language, password and Copilot launcher", () => {
    const src = read("src/components/control-panel/ProfileSecuritySection.tsx");
    for (const name of ["avatarFile", "displayName", "phone", "email", "preferredLang", "currentPassword", "newPassword", "confirmPassword", "copilotLauncherVisible", "copilotStartMinimized"]) {
      assert.ok(src.includes(`name="${name}"`), name);
    }
    assert.match(src, /\/api\/users\/me\/profile/);
    assert.match(src, /\/api\/users\/me\/password/);
    assert.match(read("src/components/UasAiCopilot.tsx"), /uas_copilot_launcher_hidden/);
  });

  it("governance queue previews proof files inline and offers approve/reject/override", () => {
    const src = read("src/components/PlatformBillingPanel.tsx");
    assert.match(src, /ProofPreview/);
    assert.match(src, /application\/pdf/);
    assert.match(src, /Approve/);
    assert.match(src, /override/i);
  });
});

describe("branded 12-cycle processing overlay", () => {
  it("exposes the specified timing constants", () => {
    assert.equal(PROCESSING_CYCLES, 12);
    assert.equal(PROCESSING_CYCLE_MS, 160);
    assert.equal(PROCESSING_SHOW_DELAY_MS, 200);
    assert.equal(PROCESSING_FADE_MS, 350);
    assert.equal(PROCESSING_MAX_VISIBLE_MS, 15000);
    assert.equal(PROCESSING_NAV_MAX_MS, 4000);
  });

  it("cycles through 12 steps and shows a fading tail behind the active segment", () => {
    assert.deepEqual([0, 159, 160, 320, 1919, 1920, 2080].map(stepForElapsed), [0, 0, 1, 2, 11, 0, 1]);
    assert.equal(cycleNumber(0), 1);
    assert.equal(cycleNumber(11), 12);
    assert.equal(segmentOpacity(5, 5), 1);
    assert.ok(segmentOpacity(4, 5) < 1 && segmentOpacity(3, 5) < segmentOpacity(4, 5));
    assert.equal(segmentOpacity(6, 5), 0.15);
  });

  it("never flashes for instant work, fades back on completion and re-opens if work resumes", () => {
    let s = INITIAL_PROCESSING_STATE;
    const step = (e: ProcessingEvent) => (s = reduceProcessing(s, e));
    assert.equal(step({ type: "begin" }).phase, "pending");
    assert.equal(step({ type: "end" }).phase, "hidden");

    step({ type: "begin" });
    assert.equal(step({ type: "show" }).phase, "visible");
    step({ type: "begin" });
    assert.equal(step({ type: "end" }).phase, "visible");
    assert.equal(step({ type: "end" }).phase, "fading");
    assert.equal(step({ type: "begin" }).phase, "visible");
    assert.equal(step({ type: "end" }).phase, "fading");
    assert.equal(step({ type: "faded" }).phase, "hidden");
    assert.equal(step({ type: "end" }).active, 0);
    step({ type: "begin" });
    step({ type: "show" });
    assert.deepEqual(step({ type: "reset" }), INITIAL_PROCESSING_STATE);
  });

  it("only treats same-origin page navigations as transitions", () => {
    const o = "https://trading-ye.online";
    assert.equal(isInternalNavigation("/control-panel", o, "/"), true);
    assert.equal(isInternalNavigation("/", o, "/"), false);
    for (const h of ["/api/x", "/downloads/a.apk", "https://evil.example/", "#top", "mailto:a@b.c", "/logo.png", ""]) {
      assert.equal(isInternalNavigation(h, o, "/"), false, h);
    }
  });

  it("renders the mark, 12 ring segments, cycle counter and bilingual label; hides when idle", () => {
    const label = { ar: "جارٍ المعالجة…", en: "Processing…" };
    const visible = renderToStaticMarkup(createElement(TradingYeProcessingOverlay, { phase: "visible", label }));
    assert.match(visible, /data-testid="trading-ye-processing-overlay"/);
    assert.match(visible, /data-testid="trading-ye-mark"/);
    assert.equal((visible.match(/data-testid="processing-ring-segment"/g) || []).length, 12);
    assert.match(visible, /trading-ye\.online/);
    assert.match(visible, /pointer-events-none/);
    assert.match(visible, /1<\/bdi> \/ <bdi>12|1<!-- --><\/bdi> \/ <bdi>12/);
    assert.ok(visible.includes("جارٍ المعالجة") && visible.includes("Processing"));
    assert.match(visible, /role="status"/);

    const fading = renderToStaticMarkup(createElement(TradingYeProcessingOverlay, { phase: "fading", label }));
    assert.match(fading, /opacity:0/);
    assert.match(fading, new RegExp(`opacity ${PROCESSING_FADE_MS}ms`));
    for (const phase of ["hidden", "pending"] as const) {
      assert.equal(renderToStaticMarkup(createElement(TradingYeProcessingOverlay, { phase, label })), "");
    }
    const reduced = renderToStaticMarkup(createElement(TradingYeProcessingOverlay, { phase: "fading", label, reducedMotion: true }));
    assert.match(reduced, /transition:none/);
  });

  it("is mounted in the root layout, honours reduced motion in CSS, and is wired into key async flows", () => {
    assert.match(read("src/app/layout.tsx"), /<ProcessingOverlayProvider>/);
    assert.match(read("src/app/globals.css"), /ty-processing-overlay[\s\S]*prefers-reduced-motion|prefers-reduced-motion[\s\S]*\.ty-processing-overlay/);
    const provider = read("src/components/processing/ProcessingOverlayProvider.tsx");
    assert.match(provider, /PROCESSING_MAX_VISIBLE_MS/);
    assert.match(provider, /prefers-reduced-motion/);
    for (const rel of [
      "src/components/UasAppShell.tsx",
      "src/components/SubscriptionSignup.tsx",
      "src/components/payments/PaymentAttachmentField.tsx",
      "src/components/PlatformBillingPanel.tsx",
      "src/components/control-panel/BackupsSection.tsx",
      "src/components/control-panel/UsersSessionsSection.tsx",
    ]) {
      assert.match(read(rel), /useProcessing\(\)/, rel);
    }
  });
});

describe("commercial hygiene: no agricultural or venue terms in new UI/labels", () => {
  it("passes a whole-word scan over all new or changed commercial files", () => {
    const banned = ["علاقية", "قات", "قطفة", "حصاد", "مرشة", "مقطوف", "قاعة", "حجز", "مناسبات", "أفراح"];
    const files = [
      "src/components/control-panel/PlatformConsoleShell.tsx",
      "src/components/control-panel/UsersSessionsSection.tsx",
      "src/components/control-panel/BackupsSection.tsx",
      "src/components/control-panel/ProfileSecuritySection.tsx",
      "src/components/control-panel/consoleUi.ts",
      "src/components/PlatformBillingPanel.tsx",
      "src/components/SubscriptionSignup.tsx",
      "src/components/landing/LandingInstallerCards.tsx",
      "src/components/processing/TradingYeProcessingOverlay.tsx",
      "src/components/processing/ProcessingOverlayProvider.tsx",
      "src/lib/processing/processingOverlayCore.ts",
      "src/lib/billing/subscriptionPlans.ts",
      "src/lib/controlPanel/platformBackups.ts",
      "src/lib/controlPanel/platformOverview.ts",
    ];
    for (const rel of files) {
      const tokens = read(rel).split(/[^\p{L}\p{N}_]+/u);
      for (const w of banned) assert.equal(tokens.includes(w), false, `${rel}: ${w}`);
    }
  });
});
