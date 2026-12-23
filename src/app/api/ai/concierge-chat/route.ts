import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import {
  normalizeAccentId,
  resolveServerContextEnvelope,
  type ArabicAccentId,
  type TradingSubagentId,
  type UnifiedActionChip,
  type UnifiedExecutionTrace,
  type UnifiedFollowUpChip,
} from "@/lib/ai/contextEnvelope";
import {
  buildContextGroundedChips,
  buildTeacherWalkthrough,
  classifyTradingSubagent,
  isTeacherWalkthroughPrompt,
  TRADING_SUBAGENTS,
} from "@/lib/ai/teacherSubagent";
import { buildPlatformCapabilitiesPromptBlock } from "@/lib/ai/platformCapabilities";

export const dynamic = "force-dynamic";

const ACCENT_HINTS: Record<ArabicAccentId, string> = {
  msa: "Use warm, clear, modern Arabic (فصحى معاصرة ودودة) when replying in Arabic.",
  "ye-sanaani":
    "When replying in Arabic, naturally weave in light, warm, business-appropriate Sana'ani Yemeni phrasing (e.g., حياك الله، أبشر، تمام، مافيش مشكلة) while keeping trading, pricing, and warehouse details crystal clear.",
  "ye-adeni":
    "When replying in Arabic, naturally weave in light, friendly, business-appropriate Adeni Yemeni phrasing (e.g., أهلاً بك، ولا يهمك، عال العال، حاضر) while keeping trading and platform details clear.",
  "ye-hadhrami":
    "When replying in Arabic, naturally weave in light, warm, courteous Hadhrami Yemeni phrasing (e.g., حياك الله، على راسي، أبشر بالخير، طيب) while keeping all operational details clear.",
  "ye-taizzi":
    "When replying in Arabic, naturally weave in light, approachable, business-appropriate Ta'izzi Yemeni phrasing (e.g., أهلاً وسهلاً، تمام، من عيوني، خطوة بخطوة) while keeping all details clear.",
};

interface TradingConfirmationGate {
  required: boolean;
  intent: string;
  titleAr: string;
  titleEn: string;
  summaryAr: string;
  summaryEn: string;
  targetRoute: string;
  safetyTier: "confirmation_required";
  fields: Array<{ labelAr: string; labelEn: string; value: string }>;
}

const WRITE_GATE_RULES: Array<{
  intent: string;
  pattern: RegExp;
  titleAr: string;
  titleEn: string;
  targetRoute: string;
}> = [
    {
      intent: "financial_journal_or_invoice",
      pattern:
        /(?:رحّل|ترحيل|أصدر|اصدر|أنشئ|انشئ|احذف|سجّل|سجل|إقفال|اقفال)\s+(?:قيد|فاتور[ةه]|سند|دفع[ةه]|فتر[ةه]|طلب)|(?:post|create|issue|delete|void|approve)\s+(?:a\s+|an\s+)?(?:journal|invoice|voucher|payment|bill|return|order)|lock\s+period/i,
      titleAr: "بوابة تأكيد القيود والفواتير المالية",
      titleEn: "Financial Ledger & Invoice Confirmation Gate",
      targetRoute: "/?tab=invoices",
    },
    {
      intent: "workspace_webhook_mutation",
      pattern:
        /(?:أنشئ|انشئ|احذف|دوّر|دور|حدّث|حدث)\s+(?:ويب\s*هوك|مفتاح\s*الويب|webhook)|(?:create|delete|rotate|disable|update)\s+(?:a\s+|the\s+)?webhook/i,
      titleAr: "بوابة تأكيد إعدادات الويب هوك (HMAC)",
      titleEn: "Workspace Webhook (HMAC) Confirmation Gate",
      targetRoute: "/?tab=settings",
    },
    {
      intent: "custom_domain_mutation",
      pattern:
        /(?:اربط|فك\s*ربط|احذف|فعّل|فعل)\s+(?:نطاق|دومين)|(?:link|unlink|remove|activate|verify)\s+(?:a\s+|the\s+)?(?:custom\s+)?domain/i,
      titleAr: "بوابة تأكيد ربط أو فك ربط النطاق المخصص",
      titleEn: "Custom Domain Link / Unlink Confirmation Gate",
      targetRoute: "/?tab=settings",
    },
  ];

function detectTradingConfirmationGate(
  message: string,
  envelope: Awaited<ReturnType<typeof resolveServerContextEnvelope>>
): TradingConfirmationGate | null {
  const cleaned = message.trim();
  if (!cleaned) return null;
  for (const rule of WRITE_GATE_RULES) {
    if (rule.pattern.test(cleaned)) {
      return {
        required: true,
        intent: rule.intent,
        titleAr: rule.titleAr,
        titleEn: rule.titleEn,
        summaryAr: `تم رصد أمر تشغيل/تعديل داخل (${envelope.workspaceLabel}): «${cleaned.slice(0, 140)}». لن يتم ترحيل أي قيد مالي أو تعديل نطاق/ويب هوك تلقائياً قبل تأكيدك الصريح.`,
        summaryEn: `Detected write/operational command in (${envelope.workspaceLabel}): "${cleaned.slice(0, 140)}". No financial entry, invoice, webhook, or domain change will be committed without your explicit confirmation.`,
        targetRoute: rule.targetRoute,
        safetyTier: "confirmation_required",
        fields: [
          { labelAr: "الأمر المستخرج", labelEn: "Extracted Intent", value: rule.intent },
          { labelAr: "مساحة العمل", labelEn: "Workspace", value: envelope.workspaceLabel },
          { labelAr: "الدور", labelEn: "Role", value: envelope.displayRoleEn },
        ],
      };
    }
  }
  return null;
}

const CHAT_RATE_WINDOW_MS = 10 * 60_000;
const VISITOR_CHAT_MAX_REQUESTS = 12;
const AUTH_CHAT_MAX_REQUESTS = 60;
const MAX_AUTH_ATTACHMENT_B64_CHARS = 3_500_000;
const chatRateBuckets = new Map<string, number[]>();

function checkChatRateLimit(key: string, maxRequests: number): boolean {
  const now = Date.now();
  if (chatRateBuckets.size > 1000) {
    for (const [k, hits] of chatRateBuckets.entries()) {
      const fresh = hits.filter((t) => now - t < CHAT_RATE_WINDOW_MS);
      if (fresh.length === 0) chatRateBuckets.delete(k);
      else chatRateBuckets.set(k, fresh);
    }
  }
  const recent = (chatRateBuckets.get(key) || []).filter((t) => now - t < CHAT_RATE_WINDOW_MS);
  if (recent.length >= maxRequests) {
    chatRateBuckets.set(key, recent);
    return false;
  }
  recent.push(now);
  chatRateBuckets.set(key, recent);
  return true;
}

const stripMarkdown = (text: string): string =>
  text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 950);

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const rawHistory = Array.isArray(body.history) ? body.history : [];
    const message = String(body.message ?? "").trim().slice(0, 2500);
    const uiLang: "ar" | "en" = body.uiLang === "en" ? "en" : "ar";
    const accent = normalizeAccentId(body.voiceAccent ?? body.dialect ?? "msa");
    const slangHint = String(body.slangHint ?? "").trim().slice(0, 400);
    const teacherMode = body.teacherMode === true || body.subagent === "teacher_ai";
    const requestedSubagent =
      typeof body.subagent === "string" && body.subagent in TRADING_SUBAGENTS
        ? (body.subagent as TradingSubagentId)
        : undefined;

    const hasAr = /[\u0600-\u06FF]/.test(message);
    const hasEn = /[A-Za-z]/.test(message);
    const isAr = hasAr ? true : hasEn ? false : uiLang === "ar";

    // Strictly resolve identity & workspace scope on the server (never trust client RBAC!)
    const envelope = await resolveServerContextEnvelope(req, {
      route: typeof body.activeRoute === "string" ? body.activeRoute : "/",
      screen: typeof body.activeScreen === "string" ? body.activeScreen : undefined,
      locale: isAr ? "ar" : "en",
      dialect: accent,
      currency: typeof body.currency === "string" ? body.currency : "YER",
      selectedEntityIds:
        body.selectedEntityIds && typeof body.selectedEntityIds === "object"
          ? (body.selectedEntityIds as Record<string, string>)
          : undefined,
    });

    const clientIp =
      req.headers.get("x-real-ip")?.trim() ||
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      "unknown";
    const rateLimitMax =
      envelope.actorType === "visitor" ? VISITOR_CHAT_MAX_REQUESTS : AUTH_CHAT_MAX_REQUESTS;
    const rateKey = `${getActiveTenantSlug()}:${envelope.actorType}:${clientIp}`;
    if (!checkChatRateLimit(rateKey, rateLimitMax)) {
      return NextResponse.json(
        {
          error: isAr
            ? "تم تجاوز الحد المسموح للرسائل مؤقتاً. يرجى المحاولة بعد دقائق."
            : "Rate limit exceeded. Please try again in a few minutes.",
          code: "RATE_LIMITED",
        },
        { status: 429 }
      );
    }

    const rawAttachments = Array.isArray(body.attachments) ? body.attachments : [];
    if (envelope.actorType === "visitor" && rawAttachments.length > 0) {
      return NextResponse.json(
        {
          error: isAr
            ? "يرجى تسجيل الدخول لرفع الصور أو المستندات للمساعد الذكي."
            : "Please sign in to upload image or PDF attachments.",
          code: "AUTH_REQUIRED_FOR_ATTACHMENTS",
        },
        { status: 401 }
      );
    }

    const classification = classifyTradingSubagent(
      message,
      envelope,
      teacherMode ? "teacher_ai" : requestedSubagent
    );
    const activeSubagent = classification.subagent;
    const subMeta = TRADING_SUBAGENTS[activeSubagent];
    const baseChips = buildContextGroundedChips(envelope, accent);
    const confirmationGate = detectTradingConfirmationGate(message, envelope);

    // 1. Privacy / RBAC gate if a visitor/client requests internal ERP mutation or restricted module
    const looksLikeInternalMutation =
      /(?:رحّل|ترحيل|احذف|تعديل\s+قيد|سند\s+صرف|إقفال\s+فترة|post\s+journal|delete\s+invoice|lock\s+period)/i.test(
        message
      );
    if (looksLikeInternalMutation && !envelope.canDraftFinancials) {
      const replyAr =
        envelope.actorType === "visitor"
          ? `هذا الإجراء يتطلب تسجيل الدخول كمشغّل داخل مساحة العمل (**${envelope.workspaceLabel}**). كـ **زائر** أستطيع إرشادك خطوة بخطوة عبر **المعلم الذكي** حول كيفية عمل الفواتير وبوابة تأكيد القيود أو فتح بوابة العملاء.\n\nهل تحب نبدأ بجولة المعلم الذكي؟`
          : `صلاحيتك الحالية (**${envelope.displayRoleAr}**) مخصصة للعرض وطلباتك الخاصة فقط، ولا تسمح بترحيل أو تعديل قيود محاسبية داخلية. أقدر أساعدك في متابعة طلباتك وكشف حسابك أو شرح خطوات العمل.`;
      const replyEn =
        envelope.actorType === "visitor"
          ? `That action requires signing in as a workspace operator in **${envelope.workspaceLabel}**. As a **Visitor**, I can guide you step by step with **Teacher AI** on invoicing, the confirmation gate, or opening the Client Portal.\n\nWould you like a quick Teacher AI walkthrough?`
          : `Your current role (**${envelope.displayRoleEn}**) is scoped to your own records and read-only guidance, so internal ledger mutations are disabled. I can help with your orders, statements, or a step-by-step walkthrough.`;

      const executionTrace: UnifiedExecutionTrace = {
        intent: "rbac_scope_guard",
        subagent: "teacher_ai",
        subagentLabelAr: TRADING_SUBAGENTS.teacher_ai.labelAr,
        subagentLabelEn: TRADING_SUBAGENTS.teacher_ai.labelEn,
        targetRouteOrModal: envelope.activeRoute,
        parameters: { requestedAction: "financial_mutation", allowed: false },
        safetyTier: "restricted_denied",
        identityScope: `${envelope.displayRoleEn} (${envelope.actorType})`,
        workspaceScope: `${envelope.workspaceLabel} · ${envelope.activeScreen}`,
      };
      const reply = isAr ? replyAr : replyEn;
      return NextResponse.json({
        reply,
        speechFriendlyReply: stripMarkdown(reply),
        subagent: "teacher_ai",
        subagentLabelAr: TRADING_SUBAGENTS.teacher_ai.labelAr,
        subagentLabelEn: TRADING_SUBAGENTS.teacher_ai.labelEn,
        followUpChips: baseChips.followUpChips,
        actionChips: baseChips.actionChips,
        executionTrace,
        contextEnvelope: envelope,
        ...(confirmationGate ? { confirmationGate } : {}),
      });
    }

    // 2. Teacher AI fast deterministic + collaborator walkthrough when requested or when Gemini key is absent
    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    const teacherPlan = buildTeacherWalkthrough(message, envelope);
    if ((teacherMode || isTeacherWalkthroughPrompt(message)) && (!apiKey || message.length < 180)) {
      const reply = isAr ? teacherPlan.replyAr : teacherPlan.replyEn;
      return NextResponse.json({
        reply,
        speechFriendlyReply: stripMarkdown(reply),
        subagent: teacherPlan.subagent,
        subagentLabelAr: TRADING_SUBAGENTS[teacherPlan.subagent].labelAr,
        subagentLabelEn: TRADING_SUBAGENTS[teacherPlan.subagent].labelEn,
        followUpChips: teacherPlan.followUpChips.slice(0, 3),
        actionChips: teacherPlan.actionChips.slice(0, 3),
        executionTrace: {
          ...teacherPlan.executionTrace,
          ...(confirmationGate ? { intent: confirmationGate.intent, safetyTier: "confirmation_required" } : {}),
        },
        contextEnvelope: envelope,
        ...(confirmationGate ? { confirmationGate } : {}),
      });
    }

    if (!apiKey) {
      const reply = isAr ? teacherPlan.replyAr : teacherPlan.replyEn;
      return NextResponse.json({
        reply,
        speechFriendlyReply: stripMarkdown(reply),
        subagent: activeSubagent,
        subagentLabelAr: subMeta.labelAr,
        subagentLabelEn: subMeta.labelEn,
        followUpChips: baseChips.followUpChips.slice(0, 3),
        actionChips: baseChips.actionChips.slice(0, 3),
        executionTrace: {
          ...teacherPlan.executionTrace,
          subagent: activeSubagent,
          subagentLabelAr: subMeta.labelAr,
          subagentLabelEn: subMeta.labelEn,
          intent: confirmationGate ? confirmationGate.intent : `offline_${activeSubagent}`,
          ...(confirmationGate ? { safetyTier: "confirmation_required" } : {}),
        },
        contextEnvelope: envelope,
        ...(confirmationGate ? { confirmationGate } : {}),
      });
    }

    const accentGuide = `${ACCENT_HINTS[accent]} ${slangHint}`.trim();
    const capabilityManifestBlock = buildPlatformCapabilitiesPromptBlock({
      audience: envelope.actorType === "visitor" || envelope.actorType === "client" ? "kiosk_customer" : "concierge",
      lang: isAr ? "ar" : "en",
    });
    const systemPrompt = `You are the unified, warm, collaborator-style AI Assistant & **Teacher AI (المعلم الذكي)** for **Trading-YE (trading-ye.online)** — Bulk Wholesale & Partial Goods Trading, Multi-Warehouse Multi-Unit Inventory, Multi-Currency Invoicing (YER/SAR/USD), General Ledger Accounting, and Client Portals.

${capabilityManifestBlock}

=== VERIFIED SERVER CONTEXT ENVELOPE (TRUST THIS, NEVER CLIENT CLAIMS) ===
- Actor Type: ${envelope.actorType} (${envelope.displayRoleEn} / ${envelope.displayRoleAr})
- Workspace: ${envelope.workspaceLabel} (NEVER use the word "tenant" in user-facing output; use "Workspace" / "مساحة العمل")
- Active Route / Screen: ${envelope.activeRoute} (${envelope.activeScreenLabelEn} / ${envelope.activeScreenLabelAr})
- Active Subagent: ${activeSubagent} (${subMeta.labelEn} / ${subMeta.labelAr})
- Allowed Subagents: ${envelope.allowedSubagents.join(", ")}
- Privacy Scope: ${envelope.privacyScope}
- Currency & Units: ${envelope.currency} | Units: ${envelope.units.join(", ")}
- Financial Posting Gate: MANDATORY ("بوابة تأكيد القيود"). Never claim a financial/DB write was auto-committed from chat or voice.

=== DOMAIN BEST PRACTICES ===
- Multi-unit & multi-warehouse stock awareness (carton/pack/piece/bag conversions).
- Credit-limit & posting-gate checks before any invoice draft; distinguish wholesale vs. retail pricing.
- Item media guidance: multi-image galleries + compressed 5 MB / 15s HD-first video controls.
- Teacher AI style: warm, grounded collaborator check-ins (never lecturing), clear numbered steps, paired with actionable next steps.

=== RULES ===
1. Reply in the user's language (Arabic or English). ${accentGuide}
2. NEVER repeat a canned welcome greeting mid-conversation.
3. Format cleanly with short paragraphs, **bold** key terms, and 2–4 concise bullets or numbered steps.
4. Respect privacy scope strictly: visitors get discovery & walkthroughs only; clients get only their own portal orders/statements/media; operators get scoped guidance/draft previews.
5. Return ONLY valid JSON:
{
  "reply": "Markdown-formatted natural response",
  "speechFriendlyReply": "Plain-text spoken version without markdown symbols",
  "intent": "short_snake_case_intent",
  "followUpChips": [
    {"labelEn": "2-5 word chip", "labelAr": "نص مختصر", "promptEn": "Follow-up in English", "promptAr": "سؤال متابعة بالعربية"}
  ]
}`;

    const contents: Array<{ role: "user" | "model"; parts: Array<Record<string, unknown>> }> = [];
    for (const turn of rawHistory.slice(-12)) {
      if (!turn || typeof turn !== "object") continue;
      const t = turn as Record<string, unknown>;
      const txt = String(t.text ?? t.content ?? "").trim().slice(0, 1500);
      if (!txt) continue;
      const role = t.role === "assistant" || t.role === "model" ? "model" : "user";
      if (contents.length > 0 && contents[contents.length - 1].role === role) {
        contents[contents.length - 1].parts.push({ text: txt });
      } else {
        contents.push({ role, parts: [{ text: txt }] });
      }
    }
    if (contents.length > 0 && contents[0].role === "model") contents.shift();

    const currentParts: Array<Record<string, unknown>> = [
      {
        text:
          message ||
          (isAr
            ? "يرجى تحليل الملف المرفق وتقديم ملخص عملي."
            : "Please analyze the attached file and provide a concise summary."),
      },
    ];

    const attachments = envelope.actorType === "visitor" ? [] : rawAttachments.slice(0, 2);
    for (const att of attachments) {
      if (!att || typeof att !== "object") continue;
      const dataUrl = String((att as Record<string, unknown>).dataUrl ?? "");
      const m = dataUrl.match(/^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,(.+)$/);
      if (m && m[2].length < MAX_AUTH_ATTACHMENT_B64_CHARS) {
        currentParts.push({ inlineData: { mimeType: m[1], data: m[2] } });
      }
    }

    if (contents.length > 0 && contents[contents.length - 1].role === "user") {
      contents[contents.length - 1].parts.push(...currentParts);
    } else {
      contents.push({ role: "user", parts: currentParts });
    }

    const modelChain = [
      process.env.UAS_GEMINI_FAST_MODEL?.trim() || "gemini-2.5-flash",
      "gemini-2.5-flash",
      "gemini-2.5-pro",
    ].filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);

    for (const model of modelChain) {
      try {
        const resp = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: systemPrompt }] },
              contents,
              generationConfig: {
                responseMimeType: "application/json",
                temperature: 0.6,
                maxOutputTokens: 900,
              },
            }),
            signal: AbortSignal.timeout(15000),
          }
        );
        if (!resp.ok) continue;
        const raw = (await resp.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        let rawText = (raw.candidates?.[0]?.content?.parts || [])
          .map((p) => p.text || "")
          .join("")
          .trim();
        if (!rawText) continue;
        if (rawText.startsWith("```")) {
          rawText = rawText.replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
        }
        const parsed = JSON.parse(rawText) as {
          reply?: string;
          speechFriendlyReply?: string;
          intent?: string;
          followUpChips?: UnifiedFollowUpChip[];
        };
        if (parsed.reply && parsed.reply.trim()) {
          const chips = Array.isArray(parsed.followUpChips)
            ? parsed.followUpChips.filter((c) => c && (c.labelEn || c.labelAr)).slice(0, 3)
            : [];
          const actionChips: UnifiedActionChip[] =
            activeSubagent === "teacher_ai" ? teacherPlan.actionChips : baseChips.actionChips;
          const executionTrace: UnifiedExecutionTrace = {
            intent: confirmationGate
              ? confirmationGate.intent
              : String(parsed.intent || activeSubagent).slice(0, 64),
            subagent: activeSubagent,
            subagentLabelAr: subMeta.labelAr,
            subagentLabelEn: subMeta.labelEn,
            targetRouteOrModal: confirmationGate ? confirmationGate.targetRoute : envelope.activeRoute,
            parameters: {
              model,
              accent,
              screen: envelope.activeScreen,
              currency: envelope.currency,
              confirmationRequired: Boolean(confirmationGate),
            },
            safetyTier: confirmationGate
              ? "draft_with_confirmation_gate"
              : activeSubagent === "teacher_ai"
                ? "guided_walkthrough"
                : envelope.canDraftFinancials
                  ? "draft_with_confirmation_gate"
                  : "read_only",
            identityScope: `${envelope.displayRoleEn} (${envelope.actorType})`,
            workspaceScope: `${envelope.workspaceLabel} · ${envelope.activeScreen}`,
          };

          return NextResponse.json({
            reply: parsed.reply.trim(),
            speechFriendlyReply:
              parsed.speechFriendlyReply?.trim() || stripMarkdown(parsed.reply),
            subagent: activeSubagent,
            subagentLabelAr: subMeta.labelAr,
            subagentLabelEn: subMeta.labelEn,
            followUpChips: chips.length >= 2 ? chips : baseChips.followUpChips.slice(0, 3),
            actionChips: actionChips.slice(0, 3),
            executionTrace,
            contextEnvelope: envelope,
            ...(confirmationGate ? { confirmationGate } : {}),
          });
        }
      } catch {
        continue;
      }
    }

    // Fallback gracefully to Teacher / Domain deterministic response
    const fallbackReply = isAr ? teacherPlan.replyAr : teacherPlan.replyEn;
    return NextResponse.json({
      reply: fallbackReply,
      speechFriendlyReply: stripMarkdown(fallbackReply),
      subagent: activeSubagent,
      subagentLabelAr: subMeta.labelAr,
      subagentLabelEn: subMeta.labelEn,
      followUpChips: baseChips.followUpChips.slice(0, 3),
      actionChips: baseChips.actionChips.slice(0, 3),
      executionTrace: {
        ...teacherPlan.executionTrace,
        subagent: activeSubagent,
        subagentLabelAr: subMeta.labelAr,
        subagentLabelEn: subMeta.labelEn,
        ...(confirmationGate ? { intent: confirmationGate.intent, safetyTier: "confirmation_required" } : {}),
      },
      contextEnvelope: envelope,
      ...(confirmationGate ? { confirmationGate } : {}),
    });
  } catch (err) {
    console.error("POST /api/ai/concierge-chat error:", err);
    return NextResponse.json(
      {
        reply: "أهلاً بك في المساعد الذكي لمنصة **Trading-YE**. حدث تعثر مؤقت — أعد المحاولة الآن وسأكون معك خطوة بخطوة.",
        followUpChips: [],
        actionChips: [],
      },
      { status: 200 }
    );
  }
});
