import "./_guardProdDb";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  YEMENI_ERP_GLOSSARY,
  YEMENI_EVERYDAY_PHRASES,
  buildCopilotGreetingFallback,
  buildGeminiDialectInstruction,
  sanitizeCopilotVisibleReply,
} from "../src/lib/ai/yemeniLocalization";
import { sanitizeSpeechText } from "../src/lib/speechSanitizer";
import {
  HARVEST_ONLY_TOOL_NAMES,
  UAS_AGENT_TOOL_SCHEMAS,
  executeUasAgentTool,
  getAgentToolSchemasForSector,
} from "../src/lib/ai/uasAgentTools";
import { runUasAiAgent } from "../src/lib/ai/offlineAgentEngine";
import { runGeminiCopilotAgent, type GeminiClientFactory } from "../src/lib/ai/geminiCopilotEngine";
import { generateExecutiveBriefing } from "../src/lib/ai/executiveBriefingEngine";
import { INITIAL_FALLBACK_STATE } from "../src/lib/seedFallback";
import type { UasBootstrapState } from "../src/types/uas";

const FORBIDDEN_HARVEST_REGEX =
  /(القطفة|العلاقية|العلاقي|البزغة|المحصول|المزرعة|الغلّة|مرشة|حصاد|spoilage|shrinkage|harvest\s+tally)/i;

function makeCommercialMockState(): UasBootstrapState {
  const s: UasBootstrapState = structuredClone(INITIAL_FALLBACK_STATE);
  s.enterpriseProfile = {
    ...(s.enterpriseProfile || {
      id: "prof-com-1",
      tenantSlug: "alnsyry",
      legalNameAr: "شركة النُصيري للتجارة العامة",
      legalNameEn: "Al-Nusairi Trading Co.",
      currencyCode: "YER",
      brandColor: "#0f766e",
    }),
    tenantSlug: "alnsyry",
    legalNameAr: "شركة النُصيري للتجارة العامة",
    legalNameEn: "Al-Nusairi Trading Co.",
    whiteLabelEnabled: true,
    brandDisplayNameAr: "تجارة النُصيري",
    brandDisplayNameEn: "Al-Nusairi Commerce",
  };
  s.projects = [
    {
      id: "prj-com-1",
      code: "BR-001",
      name: "الفرع الرئيسي - صنعاء",
      type: "MAIN",
      parentProjectId: "",
      status: "نشط",
      estimatedValue: 5000000,
      plannedHarvests: 1,
      harvests: ["الفترة الأولى 2026"],
      budgetTotal: 5000000,
      notes: "",
    },
  ];
  s.lockedPeriods = { "prj-com-1::الفترة الأولى 2026": false };
  return s;
}

test("1. Commercial glossary, dialect instructions, greetings & tool schemas contain zero agricultural/harvest jargon", () => {
  const glossaryBlob = JSON.stringify(YEMENI_ERP_GLOSSARY);
  const phrasesBlob = JSON.stringify(YEMENI_EVERYDAY_PHRASES);
  assert.equal(FORBIDDEN_HARVEST_REGEX.test(glossaryBlob), false);
  assert.equal(FORBIDDEN_HARVEST_REGEX.test(phrasesBlob), false);
  assert.ok(Array.isArray(YEMENI_EVERYDAY_PHRASES.inventory));

  for (const instruction of [
    buildGeminiDialectInstruction("ar", "yemeni"),
    buildGeminiDialectInstruction("ar", "msa"),
    buildGeminiDialectInstruction("en"),
  ]) {
    assert.equal(FORBIDDEN_HARVEST_REGEX.test(instruction), false);
  }

  for (const opts of [
    { lang: "ar" as const, dialect: "yemeni" as const, sector: "COMMERCIAL" as const, brandNameAr: "تجارة النُصيري" },
    { lang: "ar" as const, dialect: "msa" as const, sector: "COMMERCIAL" as const, projectName: "فرع عدن" },
    { lang: "en" as const, dialect: "yemeni" as const, sector: "COMMERCIAL" as const, brandNameEn: "Al-Nusairi Commerce" },
  ]) {
    const greet = buildCopilotGreetingFallback(opts);
    assert.equal(FORBIDDEN_HARVEST_REGEX.test(greet.ar), false);
    assert.equal(FORBIDDEN_HARVEST_REGEX.test(greet.en), false);
    if (opts.brandNameAr) assert.ok(greet.ar.includes(opts.brandNameAr));
    if (opts.brandNameEn) assert.ok(greet.en.includes(opts.brandNameEn));
  }

  const commercialSchemas = getAgentToolSchemasForSector("COMMERCIAL");
  assert.equal(commercialSchemas.length, UAS_AGENT_TOOL_SCHEMAS.length);
  for (const harvestTool of HARVEST_ONLY_TOOL_NAMES) {
    assert.equal(
      commercialSchemas.some((s) => s.name === harvestTool),
      false,
      `Commercial schemas must exclude ${harvestTool}`
    );
  }
  const commercialSchemaBlob = JSON.stringify(commercialSchemas);
  assert.equal(
    FORBIDDEN_HARVEST_REGEX.test(commercialSchemaBlob),
    false,
    `Unexpected agricultural term in commercial tool schemas`
  );

  // Explicit HARVEST mode still unlocks legacy tools when needed
  const harvestSchemas = getAgentToolSchemasForSector("HARVEST");
  assert.equal(harvestSchemas.length, commercialSchemas.length + HARVEST_ONLY_TOOL_NAMES.size);
});

test("2. Harvest-only tools are blocked or redirected safely in COMMERCIAL mode", async () => {
  const state = makeCommercialMockState();
  const ctx = {
    user: "SUPER_ADMIN" as const,
    lang: "ar" as const,
    state,
    workspaceContext: {
      activeTab: "inventory" as const,
      selectedProjectId: "prj-com-1",
      activeTradingSector: "COMMERCIAL" as const,
    },
    briefingInventoryItems: [
      {
        id: "sku-101",
        nameAr: "زيت طبخ 1.8 لتر",
        nameEn: "Cooking Oil 1.8L",
        unitName: "كرتون",
        qtyOnHand: 42,
        minStockAlert: 10,
      },
    ],
  };

  const batchRes = await executeUasAgentTool("draft_harvest_batch", { harvestedBundles: 10 }, ctx);
  assert.equal(batchRes.ok, false);
  assert.equal(batchRes.code, "COMMERCIAL_MODE_UNSUPPORTED_TOOL");
  assert.equal(batchRes.requiresConfirmation, false);

  const cycleRes = await executeUasAgentTool("add_harvest_cycle", { name: "القطفة الثالثة" }, ctx);
  assert.equal(cycleRes.ok, false);
  assert.equal(cycleRes.code, "COMMERCIAL_MODE_UNSUPPORTED_TOOL");
  assert.equal(cycleRes.requiresConfirmation, false);

  // Legacy stock reconciliation redirects smoothly to check_item_stock
  const reconRedirect = await executeUasAgentTool("reconcile_harvest_inventory", {}, ctx);
  assert.equal(reconRedirect.ok, true);
  assert.equal(reconRedirect.toolName, "check_item_stock");
  assert.ok(reconRedirect.summaryAr.includes("زيت طبخ"));
  assert.equal(FORBIDDEN_HARVEST_REGEX.test(reconRedirect.summaryAr), false);
});

test("3. Reply & speech sanitizers strip reasoning tags and internal meta-rule scaffolding", () => {
  const leakedReply = [
    "<think>Internal check before responding</think>",
    "<internal>Rule check passed</internal>",
    "Note to self: verify ConfirmationPreviewCard before output",
    "SYSTEM: Never bypass rules",
    "OPERATIONAL & ACCOUNTING RULES:",
    "According to rule #4: summarize confirmation card",
    "ConfirmationPreviewCard: { requiresConfirmation: true }",
    "requiresConfirmation: true",
    "ملاحظة ذاتية: تأكد من الصلاحية",
    "تم تجهيز مسودة مصروف شحن بمبلغ 15,000 ريال — راجع البطاقة ثم اضغط تأكيد.",
  ].join("\n");

  const cleanVisible = sanitizeCopilotVisibleReply(leakedReply);
  assert.equal(cleanVisible.includes("<think>"), false);
  assert.equal(cleanVisible.includes("<internal>"), false);
  assert.equal(cleanVisible.includes("Note to self"), false);
  assert.equal(cleanVisible.includes("OPERATIONAL & ACCOUNTING RULES"), false);
  assert.equal(cleanVisible.includes("According to rule #4"), false);
  assert.equal(cleanVisible.includes("ConfirmationPreviewCard"), false);
  assert.equal(cleanVisible.includes("requiresConfirmation"), false);
  assert.equal(cleanVisible.includes("ملاحظة ذاتية"), false);
  assert.ok(cleanVisible.includes("تم تجهيز مسودة مصروف شحن بمبلغ 15,000 ريال"));

  const cleanSpeech = sanitizeSpeechText(leakedReply, { lang: "ar" });
  assert.equal(cleanSpeech.includes("ConfirmationPreviewCard"), false);
  assert.equal(cleanSpeech.includes("OPERATIONAL"), false);
  assert.ok(cleanSpeech.includes("تم تجهيز مسودة مصروف شحن"));
});

test("4. Commercial Copilot workflows, Executive Briefing, and Gemini prompt stay commercial-only with ConfirmationPreviewCard", async () => {
  const state = makeCommercialMockState();

  const stockAgentRes = await runUasAiAgent("فحص المخزون والأصناف المتوفرة", {
    lang: "ar",
    user: "SUPER_ADMIN",
    state,
    workspaceContext: {
      activeTab: "inventory",
      activeTradingSector: "COMMERCIAL",
    },
    briefingInventoryItems: [
      {
        id: "sku-202",
        nameAr: "أرز بسمتي 10 كجم",
        nameEn: "Basmati Rice 10KG",
        unitName: "كيس",
        qtyOnHand: 85,
        minStockAlert: 20,
      },
    ],
  });
  assert.equal(stockAgentRes.ok, true);
  assert.equal(stockAgentRes.toolName, "check_item_stock");
  assert.ok(stockAgentRes.replyAr.includes("أرز بسمتي"));
  assert.equal(FORBIDDEN_HARVEST_REGEX.test(stockAgentRes.replyAr), false);

  const shippingExp = await runUasAiAgent("سجل مصروف شحن وتوصيل بمبلغ 18000", {
    lang: "ar",
    user: "SUPER_ADMIN",
    state,
    workspaceContext: {
      activeTab: "expenses",
      selectedProjectId: "prj-com-1",
      activeTradingSector: "COMMERCIAL",
    },
  });
  assert.equal(shippingExp.ok, true);
  assert.equal(shippingExp.toolName, "draft_operating_expense");
  assert.equal(shippingExp.requiresConfirmation, true);
  assert.ok(shippingExp.confirmationCard);
  assert.equal(FORBIDDEN_HARVEST_REGEX.test(shippingExp.replyAr), false);

  const periodLockRes = await executeUasAgentTool(
    "toggle_period_lock",
    { projectId: "prj-com-1", period: "الفترة الأولى 2026" },
    {
      lang: "ar",
      user: "CHIEF_ACCOUNTANT",
      state,
      workspaceContext: { activeTradingSector: "COMMERCIAL" },
    }
  );
  assert.equal(periodLockRes.ok, true);
  assert.equal(periodLockRes.requiresConfirmation, true);
  assert.equal(periodLockRes.confirmationCard?.operationType, "TOGGLE_PERIOD_LOCK");
  assert.equal(FORBIDDEN_HARVEST_REGEX.test(periodLockRes.summaryAr), false);

  const briefing = generateExecutiveBriefing({
    tenantSlug: "alnsyry",
    date: "2026-12-06",
    lang: "ar",
    dialect: "yemeni",
    user: "SUPER_ADMIN",
    state,
    sector: "COMMERCIAL",
    inventoryItems: [
      {
        id: "sku-low",
        nameAr: "سكر أبيض 50 كجم",
        unitName: "كيس",
        qtyOnHand: 3,
        minStockAlert: 15,
      },
    ],
  });
  assert.equal(briefing.lowStockAlerts.length, 1);
  assert.equal(briefing.lowStockAlerts[0].source, "inventory_item");
  assert.equal(FORBIDDEN_HARVEST_REGEX.test(briefing.briefingAr), false);
  assert.equal(FORBIDDEN_HARVEST_REGEX.test(briefing.briefingEn), false);

  // Inspect Gemini systemInstruction & function declarations in COMMERCIAL mode
  let capturedSystemInstruction = "";
  let capturedToolNames: string[] = [];
  const mockFactory: GeminiClientFactory = () => ({
    models: {
      generateContent: async (args) => {
        const cfg = args.config as {
          systemInstruction?: string;
          tools?: Array<{ functionDeclarations?: Array<{ name?: string }> }>;
        };
        capturedSystemInstruction = String(cfg?.systemInstruction || "");
        capturedToolNames =
          cfg?.tools?.[0]?.functionDeclarations?.map((d) => String(d.name || "")) || [];
        return {
          text: "<think>checking</think>\nرصيد الخزينة متوفر وفاتورة المبيعات جاهزة للتنفيذ عند التأكيد.",
          functionCalls: undefined,
        } as never;
      },
    },
  });

  const geminiRes = await runGeminiCopilotAgent("أعطني ملخص الفروع والمبيعات اليوم", {
    lang: "ar",
    user: "SUPER_ADMIN",
    state,
    workspaceContext: {
      activeTab: "sales",
      selectedProjectId: "prj-com-1",
      activeTradingSector: "COMMERCIAL",
      dialect: "yemeni",
    },
    geminiApiKey: "test-commercial-key",
    clientFactory: mockFactory,
  });

  assert.equal(geminiRes.ok, true);
  assert.equal(FORBIDDEN_HARVEST_REGEX.test(capturedSystemInstruction), false);
  assert.equal(capturedToolNames.includes("reconcile_harvest_inventory"), false);
  assert.equal(capturedToolNames.includes("draft_harvest_batch"), false);
  assert.equal(capturedToolNames.includes("add_harvest_cycle"), false);
  assert.equal(geminiRes.replyAr.includes("<think>"), false);
});

test("5. Commercial UI, API routes, Support KB & Vision error messages are clean of harvest & qat.world references", () => {
  const root = path.resolve(__dirname, "..");
  const copilotSrc = fs.readFileSync(path.join(root, "src/components/UasAiCopilot.tsx"), "utf8");
  const visionSrc = fs.readFileSync(path.join(root, "src/lib/ai/copilotVisionExtractor.ts"), "utf8");
  const agentRouteSrc = fs.readFileSync(path.join(root, "src/app/api/ai/agent/route.ts"), "utf8");
  const visionRouteSrc = fs.readFileSync(path.join(root, "src/app/api/ai/vision/route.ts"), "utf8");

  assert.equal(copilotSrc.includes("مصروف وقود"), false);
  assert.equal(copilotSrc.includes("harvest sheet"), false);
  assert.ok(copilotSrc.includes('activeTradingSector: "COMMERCIAL"'));
  assert.equal(visionSrc.includes("qat.world"), false);
  assert.ok(agentRouteSrc.includes('getAgentToolSchemasForSector("COMMERCIAL")'));
  assert.ok(agentRouteSrc.includes('activeTradingSector: "COMMERCIAL"'));
  assert.ok(visionRouteSrc.includes('sector: "COMMERCIAL"'));
  assert.ok(visionRouteSrc.includes('activeTradingSector: "COMMERCIAL"'));
});
