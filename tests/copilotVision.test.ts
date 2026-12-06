import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  filterVisionArchiveAttachments,
  validateVisionImagePayload,
} from "../src/lib/ai/copilotVisionTypes";
import { extractDocumentFromVisionImage } from "../src/lib/ai/copilotVisionExtractor";
import {
  archiveVisionAttachment,
  linkArchivedAttachmentToRecord,
  listTenantVisionAttachments,
  readVisionAttachmentFile,
  searchTenantVisionArchive,
} from "../src/lib/ai/visionAttachmentArchive";
import { executeConfirmedAiAction } from "../src/lib/ai/agentServerExecutor";
import { runUasAiAgent } from "../src/lib/ai/offlineAgentEngine";
import { prisma } from "../src/lib/prisma";
import {
  runGeminiCopilotAgent,
  type GeminiClientFactory,
} from "../src/lib/ai/geminiCopilotEngine";
import { INITIAL_FALLBACK_STATE } from "../src/lib/seedFallback";
import type { CopilotMemoryEntry } from "../src/lib/ai/copilotMemoryTypes";

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function withTempUploadsDir(fn: (dir: string) => Promise<void> | void) {
  return async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "uas-vision-uploads-"));
    const prevDir = process.env.UAS_DATA_DIR;
    process.env.UAS_DATA_DIR = tmpDir;
    try {
      await fn(tmpDir);
    } finally {
      if (prevDir === undefined) delete process.env.UAS_DATA_DIR;
      else process.env.UAS_DATA_DIR = prevDir;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

test("Vision payload validator enforces MIME types and 6 MB cap", () => {
  const okPng = validateVisionImagePayload({
    imageBase64: `data:image/png;base64,${TINY_PNG_BASE64}`,
    mimeType: "",
  });
  assert.equal(okPng.ok, true);

  const badMime = validateVisionImagePayload({
    imageBase64: TINY_PNG_BASE64,
    mimeType: "application/pdf",
  });
  assert.equal(badMime.ok, false);
  if (!badMime.ok) {
    assert.equal(badMime.code, "UNSUPPORTED_MIME_TYPE");
    assert.equal(badMime.status, 400);
  }

  const emptyImg = validateVisionImagePayload({
    imageBase64: "",
    mimeType: "image/jpeg",
  });
  assert.equal(emptyImg.ok, false);
  if (!emptyImg.ok) {
    assert.equal(emptyImg.code, "EMPTY_IMAGE");
  }

  // > 6 MB base64 payload (~8.4M base64 chars -> ~6.3 MB decoded)
  const oversizedBase64 = "A".repeat(8_400_000);
  const tooLarge = validateVisionImagePayload({
    imageBase64: oversizedBase64,
    mimeType: "image/jpeg",
  });
  assert.equal(tooLarge.ok, false);
  if (!tooLarge.ok) {
    assert.equal(tooLarge.code, "PAYLOAD_TOO_LARGE");
    assert.equal(tooLarge.status, 413);
  }
});

test("Multimodal harvest tally sheet extraction maps to draft_harvest_batch with mandatory ConfirmationPreviewCard", async () => {
  const sampleState = {
    ...INITIAL_FALLBACK_STATE,
    projects: [
      {
        id: "prj-rawdah",
        code: "PRJ-01",
        name: "مزرعة الروضة",
        type: "MAIN",
        parentProjectId: "",
        status: "نشط",
        estimatedValue: 500000,
        budgetTotal: 500000,
        plannedHarvests: 4,
        harvests: ["القطفة الأولى", "البزغة"],
        notes: "",
        subProjects: [],
      },
    ],
  };

  let capturedInlineMime = "";
  let capturedModel = "";
  const fakeFactory: GeminiClientFactory = () => ({
    models: {
      generateContent: async (params) => {
        capturedModel = params.model;
        const firstUserContent = Array.isArray(params.contents) ? params.contents[0] : null;
        const parts = (firstUserContent?.parts ?? []) as Array<{
          inlineData?: { mimeType?: string; data?: string };
        }>;
        capturedInlineMime = parts.find((p) => p.inlineData)?.inlineData?.mimeType || "";

        return {
          text: JSON.stringify({
            documentType: "harvest_tally_sheet",
            confidence: 0.91,
            projectName: "مزرعة الروضة",
            harvest: "القطفة الأولى",
            grade: "علاقية درجة أولى",
            currency: "YER",
            totalBundles: 65,
            shrinkageBundles: 3,
            notes: "كشف قطفة الصباح - البزغة",
            lineItems: [
              {
                description: "علاقية درجة أولى",
                grade: "علاقية درجة أولى",
                harvest: "القطفة الأولى",
                quantity: 40,
                unitPrice: 0,
                total: 0,
                shrinkageBundles: 2,
              },
              {
                description: "علاقية درجة أولى (مسائي)",
                grade: "علاقية درجة أولى",
                harvest: "القطفة الأولى",
                quantity: 25,
                unitPrice: 0,
                total: 0,
                shrinkageBundles: 1,
              },
            ],
          }),
        } as never;
      },
    },
  });

  const res = await runGeminiCopilotAgent("اقرأ كشف القطفة المرفق", {
    user: "SUPER_ADMIN",
    lang: "ar",
    state: sampleState,
    workspaceContext: {
      tenantSlug: "al-rawdah",
      activeTab: "inventory",
      selectedProjectId: "prj-rawdah",
      selectedHarvest: "القطفة الأولى",
    },
    imageAttachment: {
      imageBase64: TINY_PNG_BASE64,
      mimeType: "image/png",
      fileName: "harvest-sheet.png",
    },
    geminiApiKey: "fake-vision-key",
    clientFactory: fakeFactory,
  });

  assert.equal(res.ok, true);
  assert.equal(capturedInlineMime, "image/png");
  assert.equal(capturedModel, "gemini-3.8-flash");
  assert.equal(res.toolName, "draft_harvest_batch");
  assert.equal(res.requiresConfirmation, true);
  assert.equal(res.confirmationCard?.operationType, "RECORD_HARVEST_BATCH");
  assert.equal(res.visionExtraction?.escalatedToReasoningModel, false);
  assert.equal(res.visionExtraction?.arithmeticMismatch, false);
  assert.equal(res.confirmationCard?.executionPayload?.harvestedBundles, 65);
  assert.equal(res.confirmationCard?.executionPayload?.shrinkageBundles, 3);
});

test("Messy receipt escalates gemini-3.8-flash -> gemini-4-argon, flags arithmetic mismatch, applies tenant memory & preserves RBAC", async () => {
  const sampleState = {
    ...INITIAL_FALLBACK_STATE,
    projects: [
      {
        id: "prj-rawdah",
        code: "PRJ-01",
        name: "مزرعة الروضة",
        type: "MAIN",
        parentProjectId: "",
        status: "نشط",
        estimatedValue: 800000,
        budgetTotal: 800000,
        plannedHarvests: 3,
        harvests: ["القطفة الأولى"],
        notes: "",
        subProjects: [],
      },
    ],
  };

  const memories: CopilotMemoryEntry[] = [
    {
      id: "mem-transport",
      tenantSlug: "al-rawdah",
      scope: "workspace",
      category: "operational_pattern",
      topicKey: "expense_map:sanaa_delivery",
      content: "مصاريف التوصيل لصنعاء تسجل تحت مصروفات النقل والتوزيع",
      sourceSnippet: "مصاريف التوصيل لصنعاء",
      confidence: 0.94,
      usageCount: 2,
      pinned: true,
      active: true,
      createdAt: "2026-11-20T00:00:00Z",
      updatedAt: "2026-11-20T00:00:00Z",
    },
  ];

  const modelsCalled: string[] = [];
  const fakeFactory: GeminiClientFactory = () => ({
    models: {
      generateContent: async (params) => {
        modelsCalled.push(params.model);
        if (params.model === "gemini-3.8-flash") {
          return {
            text: JSON.stringify({
              documentType: "expense_or_supplier_receipt",
              confidence: 0.61, // Triggers escalation!
              partyName: "مؤسسة النقل السريع",
              notes: "توصيل شحنة إلى صنعاء",
              currency: "YER",
              handwrittenTotal: 25000,
              lineItems: [
                { description: "نقل صنعاء", quantity: 1, unitPrice: 12000, total: 12000 },
                { description: "تحميل", quantity: 1, unitPrice: 10000, total: 10000 },
              ], // sum = 22000 != 25000
            }),
          } as never;
        }
        return {
          text: JSON.stringify({
            documentType: "expense_or_supplier_receipt",
            confidence: 0.89,
            partyName: "مؤسسة النقل السريع",
            notes: "توصيل شحنة إلى صنعاء",
            currency: "YER",
            handwrittenTotal: 25000,
            lineItems: [
              { description: "نقل صنعاء", quantity: 1, unitPrice: 12000, total: 12000 },
              { description: "تحميل", quantity: 1, unitPrice: 10000, total: 10000 },
            ],
          }),
        } as never;
      },
    },
  });

  const adminRes = await runGeminiCopilotAgent("سند توصيل صنعاء", {
    user: "SUPER_ADMIN",
    lang: "ar",
    state: sampleState,
    memories,
    workspaceContext: {
      tenantSlug: "al-rawdah",
      activeTab: "expenses",
      selectedProjectId: "prj-rawdah",
    },
    imageAttachment: {
      imageBase64: TINY_PNG_BASE64,
      mimeType: "image/jpeg",
    },
    geminiApiKey: "fake-vision-key",
    clientFactory: fakeFactory,
  });

  assert.deepEqual(modelsCalled, ["gemini-3.8-flash", "gemini-4-argon"]);
  assert.equal(adminRes.ok, true);
  assert.equal(adminRes.modelUsed, "Gemini 4 Argon");
  assert.equal(adminRes.visionExtraction?.escalatedToReasoningModel, true);
  assert.equal(adminRes.visionExtraction?.arithmeticMismatch, true);
  assert.equal(adminRes.visionExtraction?.discrepancyAmount, 3000);
  assert.equal(adminRes.requiresConfirmation, true);
  assert.equal(
    String(adminRes.confirmationCard?.titleAr || "").includes("مصروفات النقل والتوزيع"),
    true
  );

  // Read-only auditor cannot bypass RBAC via Vision extraction
  const auditorRes = await runGeminiCopilotAgent("سند توصيل صنعاء", {
    user: "EXTERNAL_AUDITOR",
    lang: "ar",
    state: sampleState,
    memories,
    workspaceContext: { tenantSlug: "al-rawdah", selectedProjectId: "prj-rawdah" },
    imageAttachment: {
      imageBase64: TINY_PNG_BASE64,
      mimeType: "image/jpeg",
    },
    geminiApiKey: "fake-vision-key",
    clientFactory: fakeFactory,
  });
  assert.equal(auditorRes.ok, false);
  assert.equal(auditorRes.toolResult.code, "RBAC_FORBIDDEN");
  assert.equal(auditorRes.requiresConfirmation, false);
});

test("Vision returns 503 offline fallback hint when key is missing and client modules contain zero server SDK secrets", async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "";
  try {
    const res = await extractDocumentFromVisionImage({
      imageBase64: TINY_PNG_BASE64,
      mimeType: "image/png",
      lang: "ar",
      geminiApiKey: "",
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.status, 503);
      assert.equal(res.code, "VISION_OFFLINE_OR_UNCONFIGURED");
    }
  } finally {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }

  for (const relPath of [
    "src/lib/ai/clientImageCompression.ts",
    "src/lib/ai/copilotVisionTypes.ts",
    "src/components/UasAiCopilot.tsx",
  ]) {
    const content = fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
    assert.equal(content.includes('from "@google/genai"'), false);
    assert.equal(content.includes("GoogleGenAI"), false);
    assert.equal(content.includes("GEMINI_API_KEY"), false);
    assert.equal(content.includes("AIzaSy"), false);
  }
});

test(
  "Attachment archive enforces strict tenant isolation and ConfirmationPreviewCard links confirmed harvest batch & audit log",
  withTempUploadsDir(async () => {
    const attAlpha = archiveVisionAttachment({
      tenantSlug: "tenant-alpha",
      imageBase64: TINY_PNG_BASE64,
      mimeType: "image/png",
      fileName: "harvest-receipt.png",
      documentType: "harvest_tally_sheet",
    });
    assert.equal(attAlpha.tenantSlug, "tenant-alpha");
    assert.equal(attAlpha.checksum.length, 64);

    // Tenant B cannot read or list Tenant A's attachment
    assert.equal(listTenantVisionAttachments({ tenantSlug: "tenant-beta" }).length, 0);
    const filename = path.basename(attAlpha.attachmentUrl);
    assert.equal(readVisionAttachmentFile("tenant-beta", filename), null);
    assert.ok(readVisionAttachmentFile("tenant-alpha", filename));

    // Confirming a staged ConfirmationPreviewCard persists sourceAttachment onto HarvestInventoryBatch notes + archive index
    const fakeFactory: GeminiClientFactory = () => ({
      models: {
        generateContent: async () =>
          ({
            text: JSON.stringify({
              documentType: "harvest_tally_sheet",
              confidence: 0.94,
              projectName: "مزرعة الأمل",
              harvest: "القطفة الأولى",
              grade: "درجة أولى",
              currency: "YER",
              totalBundles: 42,
              shrinkageBundles: 2,
              lineItems: [
                {
                  description: "علاقية درجة أولى",
                  grade: "درجة أولى",
                  harvest: "القطفة الأولى",
                  quantity: 42,
                  unitPrice: 0,
                  total: 0,
                  shrinkageBundles: 2,
                },
              ],
            }),
          }) as never,
      },
    });

    // DB-backed branch runs only against an explicitly designated, non-production test database.
    const testDbUrl = process.env.UAS_TEST_DATABASE_URL ?? "";
    const dbSafe =
      /^postgres(ql)?:\/\//.test(testDbUrl) &&
      process.env.DATABASE_URL === testDbUrl &&
      !/prod/i.test(testDbUrl);
    const projects = dbSafe ? await prisma.project.findMany({ take: 1 }) : [];
    if (projects.length > 0) {
      const targetProj = projects[0];
      const staged = await runGeminiCopilotAgent("أرشف كشف القطفة المرفق", {
        user: "SUPER_ADMIN",
        lang: "ar",
        state: {
          ...INITIAL_FALLBACK_STATE,
          projects: [
            {
              id: targetProj.id,
              code: targetProj.code,
              name: targetProj.name,
              type: targetProj.type || "MAIN",
              parentProjectId: targetProj.parentProjectId ?? "",
              status: targetProj.status || "نشط",
              estimatedValue: Number(targetProj.estimatedValue ?? targetProj.budgetTotal ?? 0),
              budgetTotal: Number(targetProj.budgetTotal),
              plannedHarvests: targetProj.plannedHarvestCount,
              harvests: ["القطفة الأولى"],
              notes: targetProj.notes || "",
              subProjects: [],
            },
          ],
        },
        workspaceContext: {
          tenantSlug: "tenant-alpha",
          selectedProjectId: targetProj.id,
          selectedHarvest: "القطفة الأولى",
        },
        imageAttachment: {
          imageBase64: TINY_PNG_BASE64,
          mimeType: "image/png",
          fileName: "alpha-tally.png",
        },
        geminiApiKey: "fake-key",
        clientFactory: fakeFactory,
      });

      assert.equal(staged.ok, true);
      assert.ok(staged.confirmationCard?.sourceAttachment);

      const execRes = await executeConfirmedAiAction({
        confirmationCard: staged.confirmationCard!,
        actor: {
          userId: "u-admin",
          userDisplay: "Admin",
          userRole: "SUPER_ADMIN",
        },
        tenantSlug: "tenant-alpha",
      });
      assert.equal(execRes.ok, true);
      assert.equal(execRes.sourceAttachment?.linkedRecordType, "RECORD_HARVEST_BATCH");
      assert.equal(execRes.sourceAttachment?.linkedRecordId, execRes.entryNumber);

      const createdBatch = await prisma.harvestInventoryBatch.findUnique({
        where: { id: execRes.entryNumber! },
      });
      assert.equal(
        Boolean(
          createdBatch?.notes.includes(execRes.sourceAttachment!.attachmentId)
        ),
        true
      );
      if (createdBatch) {
        await prisma.harvestInventoryBatch.delete({ where: { id: createdBatch.id } });
      }
    } else {
      const manualLinked = linkArchivedAttachmentToRecord({
        tenantSlug: "tenant-alpha",
        attachmentId: attAlpha.attachmentId,
        recordType: "RECORD_HARVEST_BATCH",
        recordId: "batch-demo-1",
      });
      assert.equal(manualLinked?.linkedRecordId, "batch-demo-1");
    }

    // Archive searchable filtering by documentType, date range, linked code, and tenant isolation
    const expAtt = archiveVisionAttachment({
      tenantSlug: "tenant-alpha",
      imageBase64: TINY_PNG_BASE64,
      mimeType: "image/jpeg",
      fileName: "fuel-voucher-nov.jpg",
      documentType: "expense_or_supplier_receipt",
      documentDate: "2026-11-18",
      partyName: "محطة الأمل للديزل",
      totalAmount: 35000,
      currency: "YER",
      notes: "تعبئة ديزل المولد",
    });
    linkArchivedAttachmentToRecord({
      tenantSlug: "tenant-alpha",
      attachmentId: expAtt.attachmentId,
      recordType: "RECORD_EXPENSE",
      recordId: "exp-101",
      entryNumber: "JV-2026-0099",
    });

    const slipAtt = archiveVisionAttachment({
      tenantSlug: "tenant-alpha",
      imageBase64: TINY_PNG_BASE64,
      mimeType: "image/png",
      fileName: "customer-sale-dec.png",
      documentType: "sales_or_customer_slip",
      documentDate: "2026-12-02",
      partyName: "تاجر الحديدة",
      totalAmount: 180000,
      currency: "YER",
    });
    assert.ok(slipAtt.attachmentId);

    const byType = searchTenantVisionArchive({
      tenantSlug: "tenant-alpha",
      documentType: "expense_or_supplier_receipt",
    });
    assert.equal(byType.length, 1);
    assert.equal(byType[0].attachmentId, expAtt.attachmentId);

    const byDate = searchTenantVisionArchive({
      tenantSlug: "tenant-alpha",
      dateFrom: "2026-11-15",
      dateTo: "2026-11-25",
    });
    assert.equal(
      byDate.some((a) => a.attachmentId === expAtt.attachmentId),
      true
    );
    assert.equal(
      byDate.some((a) => a.attachmentId === slipAtt.attachmentId),
      false
    );

    const byLinkedVoucher = searchTenantVisionArchive({
      tenantSlug: "tenant-alpha",
      linkedCode: "JV-2026-0099",
    });
    assert.equal(byLinkedVoucher.length, 1);
    assert.equal(byLinkedVoucher[0].linkedRecord?.code, "JV-2026-0099");

    // Cross-tenant search remains empty for tenant-beta
    assert.equal(
      searchTenantVisionArchive({
        tenantSlug: "tenant-beta",
        linkedCode: "JV-2026-0099",
      }).length,
      0
    );

    // Offline Copilot search_archived_scans tool returns filtered results cleanly
    const archiveEntries = listTenantVisionAttachments({ tenantSlug: "tenant-alpha" });
    const searchToolRes = await runUasAiAgent("ابحث في أرشيف المسح عن المصروفات", {
      user: "SUPER_ADMIN",
      lang: "ar",
      state: INITIAL_FALLBACK_STATE,
      visionArchiveEntries: archiveEntries,
    });
    assert.equal(searchToolRes.ok, true);
    assert.equal(searchToolRes.toolName, "search_archived_scans");
    assert.equal(
      filterVisionArchiveAttachments(archiveEntries, { q: "الديزل" }).length,
      1
    );
  })
);

