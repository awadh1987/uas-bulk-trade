import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { getActiveTenantId, getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { signConfirmationCard, verifyConfirmationCard } from "@/lib/authSession";
import { getBootstrapState } from "@/lib/serverBootstrap";
import {
  getAgentToolSchemasForSector,
  type ConfirmationPreviewCard,
  type UasAgentToolName,
  type UasWorkspaceContext,
} from "@/lib/ai/uasAgentTools";
import {
  DEFAULT_GEMINI_FAST_MODEL,
  DEFAULT_GEMINI_REASONING_MODEL,
  runGeminiCopilotAgent,
} from "@/lib/ai/geminiCopilotEngine";
import {
  buildServerAgentContext,
  executeConfirmedAiAction,
} from "@/lib/ai/agentServerExecutor";
import {
  isDialectLearningConfigEntry,
  isDialectTermMemoryEntry,
  normalizeMemoryTenantSlug,
} from "@/lib/ai/copilotMemoryTypes";
import {
  getUserDialectLearningEnabled,
  recordMemoryUsage,
  retrieveServerCopilotMemories,
} from "@/lib/ai/copilotMemoryStore";
import { learnFromCopilotTurn } from "@/lib/ai/copilotLearner";
import {
  normalizeAccentId,
  resolveServerContextEnvelope,
  type TradingSubagentId,
  type UnifiedExecutionTrace,
} from "@/lib/ai/contextEnvelope";
import {
  buildContextGroundedChips,
  buildTeacherWalkthrough,
  classifyTradingSubagent,
  isTeacherWalkthroughPrompt,
  TRADING_SUBAGENTS,
} from "@/lib/ai/teacherSubagent";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "dashboard", action: "view" });
    if (!auth.ok) return auth.response;

    const geminiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());
    const commercialTools = getAgentToolSchemasForSector("COMMERCIAL");
    return NextResponse.json({
      success: true,
      agent: "Commercial Trading & Accounting AI Copilot",
      geminiEnabled: geminiConfigured,
      models: {
        fast: process.env.UAS_GEMINI_FAST_MODEL || DEFAULT_GEMINI_FAST_MODEL,
        reasoning: process.env.UAS_GEMINI_REASONING_MODEL || DEFAULT_GEMINI_REASONING_MODEL,
      },
      tiers: geminiConfigured
        ? ["gemini_4_argon", "gemini_3_8_flash", "tier2_local_ollama", "tier3_offline_deterministic"]
        : ["tier2_local_ollama", "tier3_offline_deterministic"],
      confirmationGate: "MANDATORY_FOR_ALL_FINANCIAL_WRITES",
      tools: commercialTools,
    });
  } catch (err: unknown) {
    console.error("GET /api/ai/agent error:", err);
    return NextResponse.json(
      { success: false, error: "تعذر تحميل بيانات المساعد الذكي / Failed to load AI agent metadata" },
      { status: 500 }
    );
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {});
    if (!auth.ok) return auth.response;
    const actor = auth.actor;
    const lang = body.lang === "en" || body.lang === "ar" ? body.lang : undefined;

    const serverTenantSlug = normalizeMemoryTenantSlug(
      getActiveTenantSlug() || getActiveTenantId() || "default"
    );

    // 1. Handle explicit user confirmation click ("تأكيد وترحيل / Confirm & Execute")
    if (body.confirmAction && typeof body.confirmAction === "object") {
      const card = body.confirmAction as ConfirmationPreviewCard;
      const activeTenant = getActiveTenantId();
      if (
        !verifyConfirmationCard(card as unknown as Record<string, unknown>, {
          tenantSlug: serverTenantSlug,
          userId: actor.userId,
        }) &&
        !verifyConfirmationCard(card as unknown as Record<string, unknown>, {
          tenantSlug: activeTenant,
          userId: actor.userId,
        })
      ) {
        return jsonError(
          "INVALID_CONFIRMATION_TOKEN: بطاقة التأكيد غير موقعة أو تم تعديلها. يرجى إعادة المعاينة من المساعد الذكي.",
          403
        );
      }
      const execRes = await executeConfirmedAiAction({
        confirmationCard: card,
        actor,
        tenantSlug: serverTenantSlug,
      });

      const state = execRes.ok ? await getBootstrapState() : undefined;
      return NextResponse.json(
        {
          success: execRes.ok,
          confirmedExecution: true,
          ...execRes,
          reply: lang === "en" ? execRes.summaryEn : execRes.summaryAr,
          state,
        },
        { status: execRes.status }
      );
    }

    // 2. Normal reasoning & tool execution
    const prompt = String(body.prompt ?? body.query ?? body.message ?? "").trim();
    const serverCtx = await buildServerAgentContext(actor, lang);
    const workspaceContext =
      body.workspaceContext && typeof body.workspaceContext === "object"
        ? (body.workspaceContext as UasWorkspaceContext)
        : undefined;

    const explicitTool =
      body.explicitTool && typeof body.explicitTool === "object"
        ? (body.explicitTool as { toolName: UasAgentToolName; args: Record<string, unknown> })
        : undefined;

    const conversationHistory = Array.isArray(body.conversationHistory)
      ? (body.conversationHistory as Array<{ role: "user" | "assistant"; text: string }>)
      : undefined;

    const imageAttachmentRaw =
      body.imageAttachment && typeof body.imageAttachment === "object"
        ? (body.imageAttachment as Record<string, unknown>)
        : null;
    const imageAttachment =
      imageAttachmentRaw && typeof imageAttachmentRaw.imageBase64 === "string"
        ? {
          imageBase64: imageAttachmentRaw.imageBase64,
          mimeType: String(imageAttachmentRaw.mimeType ?? "image/jpeg"),
          fileName:
            typeof imageAttachmentRaw.fileName === "string"
              ? imageAttachmentRaw.fileName
              : undefined,
        }
        : undefined;

    const tenantSlug = serverTenantSlug;
    const accent = normalizeAccentId(body.voiceAccent ?? body.dialect ?? workspaceContext?.dialect ?? "ye-sanaani");
    const dialect: "yemeni" | "msa" = accent === "msa" ? "msa" : "yemeni";
    const teacherMode = body.teacherMode === true || body.subagent === "teacher_ai";
    const requestedSubagent =
      typeof body.subagent === "string" && body.subagent in TRADING_SUBAGENTS
        ? (body.subagent as TradingSubagentId)
        : undefined;

    const contextEnvelope = await resolveServerContextEnvelope(req, {
      route: workspaceContext?.activeTab ? `/${workspaceContext.activeTab}` : "/",
      screen: workspaceContext?.activeTab || "dashboard",
      locale: lang || "ar",
      dialect: accent,
      currency: workspaceContext?.currency || "YER",
    });

    const classification = classifyTradingSubagent(
      prompt,
      contextEnvelope,
      teacherMode ? "teacher_ai" : requestedSubagent
    );
    const activeSubagent = classification.subagent;
    const subMeta = TRADING_SUBAGENTS[activeSubagent];
    const baseChips = buildContextGroundedChips(contextEnvelope, accent);

    // Teacher AI guided walkthrough fast path (only when no explicit ERP tool or image scan is requested)
    if (!explicitTool && !imageAttachment && (teacherMode || isTeacherWalkthroughPrompt(prompt))) {
      const teacherPlan = buildTeacherWalkthrough(prompt, contextEnvelope);
      return NextResponse.json({
        success: true,
        ok: true,
        tierUsed: "tier1_cloud_llm",
        modelUsed: lang === "en" ? "Teacher AI · Guided Co-Pilot" : "المعلم الذكي · مرشد تفاعلي",
        reply: lang === "en" ? teacherPlan.replyEn : teacherPlan.replyAr,
        replyAr: teacherPlan.replyAr,
        replyEn: teacherPlan.replyEn,
        requiresConfirmation: false,
        subagent: "teacher_ai",
        subagentLabelAr: TRADING_SUBAGENTS.teacher_ai.labelAr,
        subagentLabelEn: TRADING_SUBAGENTS.teacher_ai.labelEn,
        followUpChips: teacherPlan.followUpChips.slice(0, 3),
        actionChips: teacherPlan.actionChips.slice(0, 3),
        executionTrace: teacherPlan.executionTrace,
        contextEnvelope,
      });
    }

    const dialectLearningEnabled =
      typeof body.dialectLearningEnabled === "boolean"
        ? body.dialectLearningEnabled
        : getUserDialectLearningEnabled({
          tenantSlug,
          userId: actor.userId,
        });

    const rawMemories = retrieveServerCopilotMemories({
      tenantSlug,
      userId: actor.userId,
      query: prompt || "دفعة مبيعات مصروف مخزون",
      activeTab: workspaceContext?.activeTab,
      limit: 10,
    });
    const activeMemories = rawMemories.filter((m) => {
      if (isDialectLearningConfigEntry(m)) return false;
      if (!dialectLearningEnabled && isDialectTermMemoryEntry(m)) return false;
      return true;
    });

    const agentResponse = await runGeminiCopilotAgent(prompt, {
      ...serverCtx,
      workspaceContext: {
        ...workspaceContext,
        tenantSlug,
        dialect,
        activeTradingSector: "COMMERCIAL",
      },
      explicitTool,
      conversationHistory,
      imageAttachment,
      memories: activeMemories,
      skipLocalLearning: true,
      enableLocalOllamaProbe: body.enableLocalOllamaProbe === true,
    });

    if (activeMemories.length > 0) {
      recordMemoryUsage({
        tenantSlug,
        memoryIds: activeMemories.map((m) => m.id),
      });
    }

    const editedDraftContext =
      typeof body.editedDraftContext === "string" ? body.editedDraftContext : undefined;
    const learnResult =
      prompt || editedDraftContext
        ? await learnFromCopilotTurn({
          prompt,
          assistantReply: agentResponse.reply,
          tenantSlug,
          userId: actor.userId ?? undefined,
          activeTab: workspaceContext?.activeTab,
          editedDraftContext,
          dialect,
          dialectLearningEnabled,
        })
        : { learnedEvents: [], forgottenEntries: [] };

    const signedResponse =
      agentResponse.confirmationCard
        ? {
          ...agentResponse,
          confirmationCard: signConfirmationCard(
            agentResponse.confirmationCard as unknown as Record<string, unknown>,
            { tenantSlug, userId: actor.userId }
          ),
        }
        : agentResponse;

    const executionTrace: UnifiedExecutionTrace = {
      intent: String(agentResponse.toolName || activeSubagent),
      subagent: activeSubagent,
      subagentLabelAr: subMeta.labelAr,
      subagentLabelEn: subMeta.labelEn,
      targetRouteOrModal: agentResponse.navigationTab
        ? `tab:${agentResponse.navigationTab}`
        : agentResponse.confirmationCard
        ? "modal:posting_confirmation_gate"
        : `tab:${contextEnvelope.activeScreen}`,
      parameters: {
        model: agentResponse.modelUsed || "erp_agent",
        accent,
        currency: contextEnvelope.currency,
        confirmationRequired: Boolean(agentResponse.confirmationCard),
      },
      safetyTier: agentResponse.confirmationCard
        ? "draft_with_confirmation_gate"
        : activeSubagent === "teacher_ai"
        ? "guided_walkthrough"
        : "read_only",
      identityScope: `${contextEnvelope.displayRoleEn} (${contextEnvelope.actorType})`,
      workspaceScope: `${contextEnvelope.workspaceLabel} · ${contextEnvelope.activeScreen}`,
    };

    return NextResponse.json({
      success: true,
      ...signedResponse,
      subagent: activeSubagent,
      subagentLabelAr: subMeta.labelAr,
      subagentLabelEn: subMeta.labelEn,
      followUpChips: baseChips.followUpChips.slice(0, 3),
      actionChips: baseChips.actionChips.slice(0, 3),
      executionTrace,
      contextEnvelope,
      ...(learnResult.learnedEvents.length > 0
        ? { learnedEvents: learnResult.learnedEvents }
        : {}),
      ...(learnResult.forgottenEntries.length > 0
        ? { forgottenEntries: learnResult.forgottenEntries }
        : {}),
      ...(activeMemories.length > 0 ? { appliedMemoriesCount: activeMemories.length } : {}),
    });
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : undefined;
    console.error("POST /api/ai/agent error:", err);
    return NextResponse.json(
      {
        success: false,
        error: errMsg || "تعذر تنفيذ طلب المساعد الذكي / Failed to process AI Copilot request",
      },
      { status: 500 }
    );
  }
});
