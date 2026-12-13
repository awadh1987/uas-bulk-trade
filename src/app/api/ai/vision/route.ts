/**
 * UAS Enterprise — Multimodal Camera & Image Vision API (/api/ai/vision)
 *
 * Accepts JPEG/PNG/WEBP receipt, supplier bill, sales slip, or handwritten harvest
 * tally sheet images (`multipart/form-data` or JSON base64), extracts structured
 * fields via `@google/genai` (with `gemini-3.8-flash` -> `gemini-4-argon` escalation),
 * grounds against tenant Copilot memory, and maps directly to a ConfirmationPreviewCard
 * via `executeUasAgentTool` (`requiresConfirmation: true`).
 */
import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction } from "@/lib/apiHelpers";
import { signConfirmationCard } from "@/lib/authSession";
import { getActiveTenantId, getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { normalizeMemoryTenantSlug } from "@/lib/ai/copilotMemoryTypes";
import { retrieveServerCopilotMemories } from "@/lib/ai/copilotMemoryStore";
import { buildServerAgentContext } from "@/lib/ai/agentServerExecutor";
import { extractDocumentFromVisionImage } from "@/lib/ai/copilotVisionExtractor";
import { executeUasAgentTool, type UasWorkspaceContext } from "@/lib/ai/uasAgentTools";
import {
  archiveVisionAttachment,
  listTenantVisionAttachments,
} from "@/lib/ai/visionAttachmentArchive";
import type { CopilotDialectMode } from "@/lib/ai/yemeniLocalization";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, {});
    if (!auth.ok) return auth.response;
    const tenantSlug = normalizeMemoryTenantSlug(
      getActiveTenantSlug() || getActiveTenantId() || "default"
    );
    const recordId = req.nextUrl?.searchParams.get("recordId") || undefined;
    const attachments = listTenantVisionAttachments({ tenantSlug, recordId });
    return NextResponse.json({
      success: true,
      tenantSlug,
      attachments,
    });
  } catch (err: unknown) {
    console.error("GET /api/ai/vision error:", err);
    return NextResponse.json(
      { success: false, error: "تعذر تحميل مرفقات الرؤية / Failed to load vision attachments" },
      { status: 500 }
    );
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const contentType = (req.headers.get("content-type") || "").toLowerCase();
    let bodyObj: Record<string, unknown> = {};
    let imageBase64 = "";
    let mimeType = "";
    let fileName: string | undefined;
    let authResult: Awaited<ReturnType<typeof authorizeApiAction>>;

    if (contentType.includes("multipart/form-data")) {
      authResult = await authorizeApiAction({}, req, {});
      if (!authResult.ok) return authResult.response;

      const formData = await req.formData();
      const file = formData.get("file");
      if (file instanceof File) {
        const buf = Buffer.from(await file.arrayBuffer());
        imageBase64 = buf.toString("base64");
        mimeType = file.type || "";
        fileName = file.name || fileName;
      }
      bodyObj = {
        prompt: formData.get("prompt") ? String(formData.get("prompt")) : "",
        lang: formData.get("lang") ? String(formData.get("lang")) : undefined,
        dialect: formData.get("dialect") ? String(formData.get("dialect")) : undefined,
      };
    } else {
      bodyObj = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      authResult = await authorizeApiAction(bodyObj, req, {});
      if (!authResult.ok) return authResult.response;

      imageBase64 = String(bodyObj.imageBase64 ?? bodyObj.image ?? "");
      mimeType = String(bodyObj.mimeType ?? "");
      fileName = typeof bodyObj.fileName === "string" ? bodyObj.fileName : undefined;
    }

    const actor = authResult.actor;

    const lang: "ar" | "en" = bodyObj.lang === "en" ? "en" : "ar";
    const dialect: CopilotDialectMode = bodyObj.dialect === "msa" ? "msa" : "yemeni";
    const prompt = String(bodyObj.prompt ?? "").trim();
    const workspaceContext =
      bodyObj.workspaceContext && typeof bodyObj.workspaceContext === "object"
        ? (bodyObj.workspaceContext as UasWorkspaceContext)
        : undefined;

    const tenantSlug = normalizeMemoryTenantSlug(
      getActiveTenantSlug() || getActiveTenantId() || "default"
    );
    const [serverCtx, activeMemories] = await Promise.all([
      buildServerAgentContext(actor, lang),
      Promise.resolve(
        retrieveServerCopilotMemories({
          tenantSlug,
          userId: actor.userId,
          query: `${prompt} دفعة مبيعات مصروف مخزون عميل`,
          activeTab: workspaceContext?.activeTab,
          limit: 8,
        })
      ),
    ]);

    const visionRes = await extractDocumentFromVisionImage({
      imageBase64,
      mimeType,
      fileName,
      prompt,
      lang,
      dialect,
      tenantSlug,
      state: serverCtx.state,
      memories: activeMemories,
      selectedProjectId: workspaceContext?.selectedProjectId,
      selectedHarvest: workspaceContext?.selectedHarvest,
      sector: "COMMERCIAL",
    });

    if (!visionRes.ok) {
      return NextResponse.json(
        {
          success: false,
          code: visionRes.code,
          fallback: visionRes.status === 503,
          error: lang === "en" ? visionRes.errorEn : visionRes.errorAr,
          errorAr: visionRes.errorAr,
          errorEn: visionRes.errorEn,
        },
        { status: visionRes.status }
      );
    }

    const { extraction } = visionRes;
    const sourceAttachment =
      extraction.sourceAttachment ??
      archiveVisionAttachment({
        tenantSlug,
        imageBase64,
        mimeType,
        fileName,
        documentType: extraction.documentType,
      });

    const toolResult = await executeUasAgentTool(
      extraction.mappedToolCall.toolName,
      extraction.mappedToolCall.args,
      {
        ...serverCtx,
        lang,
        workspaceContext: {
          ...workspaceContext,
          activeTradingSector: "COMMERCIAL",
        },
        memories: activeMemories,
        sourceAttachment,
      }
    );

    const replyAr = `${extraction.summaryAr}\n\n${toolResult.summaryAr}`;
    const replyEn = `${extraction.summaryEn}\n\n${toolResult.summaryEn}`;

    const signedConfirmationCard = toolResult.confirmationCard
      ? signConfirmationCard(
        toolResult.confirmationCard as unknown as Record<string, unknown>,
        { tenantSlug, userId: actor.userId }
      )
      : undefined;

    return NextResponse.json({
      success: true,
      tenantSlug,
      extraction,
      sourceAttachment,
      toolName: extraction.mappedToolCall.toolName,
      toolArgs: extraction.mappedToolCall.args,
      toolResult: signedConfirmationCard
        ? { ...toolResult, confirmationCard: signedConfirmationCard }
        : toolResult,
      requiresConfirmation: Boolean(
        signedConfirmationCard || toolResult.requiresConfirmation
      ),
      confirmationCard: signedConfirmationCard,
      clarificationPrompt: toolResult.clarificationPrompt,
      escalationCard: toolResult.escalationCard,
      reply: lang === "en" ? replyEn : replyAr,
      replyAr,
      replyEn,
    });
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : undefined;
    console.error("POST /api/ai/vision error:", err);
    return NextResponse.json(
      {
        success: false,
        error: errMsg || "تعذر تحليل صورة المستند / Failed to process vision image",
      },
      { status: 500 }
    );
  }
});
