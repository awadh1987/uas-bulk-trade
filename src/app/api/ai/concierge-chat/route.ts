import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

type AccentId = "msa" | "ye-sanaani" | "ye-adeni" | "ye-hadhrami" | "ye-taizzi";

const ACCENT_HINTS: Record<AccentId, string> = {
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

interface FollowUpChip {
  labelEn: string;
  labelAr: string;
  promptEn: string;
  promptAr: string;
}

const stripMarkdown = (text: string): string =>
  text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 950);

const defaultFollowUps = (accent: AccentId): FollowUpChip[] => [
  {
    labelEn: "Wholesale & partial goods",
    labelAr: "تجارة الجملة والتجزئة",
    promptEn: "How does Trading-YE manage bulk wholesale and partial goods inventory across warehouses?",
    promptAr: "كيف تدير منصة Trading-YE مخزون الجملة والبضائع المجزأة عبر المستودعات؟",
  },
  {
    labelEn: "Multi-currency invoicing",
    labelAr: "الفوترة متعددة العملات",
    promptEn: "Explain how YER, SAR, and USD invoicing and client portals work on Trading-YE.",
    promptAr: "اشرح لي كيف تعمل الفواتير بالريال اليمني والسعودي والدولار وبوابة العملاء.",
  },
  accent === "msa"
    ? {
        labelEn: "Ask in Yemeni Arabic",
        labelAr: "تحدث باللهجة اليمنية",
        promptEn: "كلّمني باللهجة اليمنية واشرح لي كيف تساعدني Trading-YE في إدارة مبيعات الجملة والمستودعات.",
        promptAr: "كلّمني باللهجة اليمنية واشرح لي كيف تساعدني Trading-YE في إدارة مبيعات الجملة والمستودعات.",
      }
    : {
        labelEn: "Warehouse & ledger flow",
        labelAr: "المستودعات ودفتر الأستاذ",
        promptEn: "Walk me through connecting warehouse stock movements with the general ledger.",
        promptAr: "اشرح لي كيف ترتبط حركة المستودعات مع دفتر الأستاذ والفواتير.",
      },
];

function buildFallbackReply(
  userText: string,
  isAr: boolean,
  accent: AccentId,
  turnCount: number
) {
  const lower = userText.toLowerCase();
  if (
    /warehouse|stock|bulk|partial|inventory|مستودع|مخزن|جملة|تجزئة|بضائع/.test(lower)
  ) {
    const reply = isAr
      ? "تدعم منصة **Trading-YE** إدارة تجارة الجملة والبضائع المجزأة بدقة عبر:\n\n- **مستودعات متعددة:** تتبّع فوري للكميات والتحويلات وتنبيهات الحد الأدنى للمخزون.\n- **وحدات الجملة والتجزئة:** بيع بالكرتون أو العبوة أو الوزن مع تحويل تلقائي للوحدات والتكلفة.\n- **ربط مباشر بالفواتير:** كل فاتورة مبيعات أو مشتريات تحدّث الرصيد المخزني ودفتر الأستاذ.\n\nهل تدير مستودعاً واحداً أم عدة فروع ومخازن حالياً؟"
      : "**Trading-YE** streamlines bulk wholesale and partial-goods operations with:\n\n- **Multi-Warehouse Tracking:** Real-time stock balances, inter-branch transfers, and reorder alerts.\n- **Bulk & Partial Units:** Sell by carton, pallet, or partial unit with automatic unit conversion and cost tracking.\n- **Direct Ledger Sync:** Sales and purchase invoices update stock and accounting balances automatically.\n\nAre you managing a single warehouse or multiple branches today?";
    return {
      reply,
      speechFriendlyReply: stripMarkdown(reply),
      followUpChips: defaultFollowUps(accent),
    };
  }
  if (/invoice|currency|yer|sar|usd|ledger|accounting|فاتور|عملة|محاسب|حساب/.test(lower)) {
    const reply = isAr
      ? "توفر **Trading-YE** منظومة فوترة ومحاسبة متكاملة للتجارة:\n\n- **تعدد العملات (YER / SAR / USD):** تسجيل الفواتير والسندات مع حفظ سعر الصرف وتقارير الأرباح.\n- **دفتر الأستاذ وميزان المراجعة:** ترحيل تلقائي للقيود وكشوف حسابات العملاء والموردين.\n- **بوابات العملاء:** تمكين عملاء الجملة من متابعة الفواتير وكشف الحساب والطلبات.\n\n*تنبيه: هذه معلومات إرشادية تشغيلية ولا تُعد استشارة مالية أو ضريبية أو قانونية معتمدة.*"
      : "**Trading-YE** includes integrated multi-currency trading and ledger tools:\n\n- **Multi-Currency (YER / SAR / USD):** Issue invoices and receipts with exchange-rate tracking.\n- **General Ledger & Statements:** Automated journal entries plus customer and supplier account statements.\n- **Client Portals:** Let wholesale buyers view orders, invoices, and live balances.\n\n*Note: Guidance is informational only and not licensed financial, tax, or legal advice.*";
    return {
      reply,
      speechFriendlyReply: stripMarkdown(reply),
      followUpChips: defaultFollowUps(accent),
    };
  }
  if (turnCount > 0) {
    const reply = isAr
      ? `فهمت استفسارك حول **${userText.slice(0, 60)}**.\n\nيمكنني مساعدتك خطوة بخطوة داخل **Trading-YE** سواء في **إدارة المخزون والجملة**، أو **الفواتير متعددة العملات**، أو **بوابات العملاء والتقارير**. ما النقطة المحددة التي تود التفصيل فيها الآن؟`
      : `Got it — regarding **${userText.slice(0, 60)}**, I can walk you through **bulk & partial inventory**, **multi-currency invoicing**, **warehouse transfers**, or **client portals** on **Trading-YE**. Which part would you like to dive into first?`;
    return {
      reply,
      speechFriendlyReply: stripMarkdown(reply),
      followUpChips: defaultFollowUps(accent),
    };
  }
  const greetAr =
    accent !== "msa"
      ? "حياك الله يا غالي! أهلاً بك في المساعد الذكي لمنصة **Trading-YE**."
      : "أهلاً بك! أنا المساعد الذكي لمنصة **Trading-YE** لتجارة الجملة والبضائع المجزأة.";
  const reply = isAr
    ? `${greetAr}\n\nأقدر أساعدك في:\n- **إدارة الجملة والمستودعات** وتتبع البضائع المجزأة\n- **الفوترة متعددة العملات (YER/SAR/USD)** وكشوف الحسابات\n- **بوابات العملاء** وتقارير الأداء\n\nكيف أقدر أخدمك اليوم؟`
    : "Hi there! I'm the **Trading-YE** AI Concierge for wholesale & partial-goods trading.\n\nI can help with:\n- **Bulk & Partial Inventory** across warehouses\n- **Multi-Currency Invoicing (YER / SAR / USD)** & ledger workflows\n- **Client Portals** and trading operations\n\nWhat would you like to explore today?";
  return {
    reply,
    speechFriendlyReply: stripMarkdown(reply),
    followUpChips: defaultFollowUps(accent),
  };
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const rawHistory = Array.isArray(body.history) ? body.history : [];
    const message = String(body.message ?? "").trim().slice(0, 2500);
    const uiLang = body.uiLang === "en" ? "en" : "ar";
    const accentRaw = String(body.voiceAccent ?? "msa") as AccentId;
    const accent: AccentId = accentRaw in ACCENT_HINTS ? accentRaw : "msa";
    const slangHint = String(body.slangHint ?? "").trim().slice(0, 400);

    const hasAr = /[\u0600-\u06FF]/.test(message);
    const hasEn = /[A-Za-z]/.test(message);
    const isAr = hasAr ? true : hasEn ? false : uiLang === "ar";

    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey) {
      return NextResponse.json(
        buildFallbackReply(message || "hello", isAr, accent, rawHistory.length)
      );
    }

    const accentGuide = `${ACCENT_HINTS[accent]} ${slangHint}`.trim();
    const systemPrompt = `You are the warm, intelligent, human-like AI Concierge for **Trading-YE (trading-ye.online)** — a cloud & enterprise platform for **Bulk Wholesale & Partial Goods Trading, Multi-Warehouse Inventory, Multi-Currency Invoicing (YER/SAR/USD), General Ledger Accounting, and Client Portals**.

=== RULES ===
1. Be genuinely helpful, concise, and conversational (Gemini-style).
2. NEVER repeat a canned welcome greeting mid-conversation. Use conversation history to answer follow-ups naturally.
3. Format replies cleanly with short paragraphs, **bold** key points, and 2–4 concise bullets (\`- ...\`).
4. Language & Dialect: Reply in the user's language (Arabic or English). ${accentGuide}
5. Domain Safety Guardrail: Provide operational & software guidance only. Never give licensed financial, tax, investment, or legal guarantees; when tax/accounting compliance or legal disputes come up, include a brief reminder to confirm with a certified accountant or legal advisor.
6. Return ONLY valid JSON matching:
{
  "reply": "Markdown-formatted natural response",
  "speechFriendlyReply": "Plain-text spoken version without markdown symbols",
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
    if (contents.length > 0 && contents[0].role === "model") {
      contents.shift();
    }

    const currentParts: Array<Record<string, unknown>> = [
      {
        text:
          message ||
          (isAr
            ? "يرجى تحليل الملف المرفق وتقديم ملخص عملي."
            : "Please analyze the attached file and provide a concise summary."),
      },
    ];

    const attachments = Array.isArray(body.attachments) ? body.attachments.slice(0, 2) : [];
    for (const att of attachments) {
      if (!att || typeof att !== "object") continue;
      const dataUrl = String((att as Record<string, unknown>).dataUrl ?? "");
      const m = dataUrl.match(/^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,(.+)$/);
      if (m && m[2].length < 7_000_000) {
        currentParts.push({ inlineData: { mimeType: m[1], data: m[2] } });
      }
    }

    if (contents.length > 0 && contents[contents.length - 1].role === "user") {
      contents[contents.length - 1].parts.push(...currentParts);
    } else {
      contents.push({ role: "user", parts: currentParts });
    }

    for (const model of ["gemini-3.8-flash", "gemini-3.5-flash-lite"]) {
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
                temperature: 0.65,
                maxOutputTokens: 850,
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
          followUpChips?: FollowUpChip[];
        };
        if (parsed.reply && parsed.reply.trim()) {
          const chips = Array.isArray(parsed.followUpChips)
            ? parsed.followUpChips
                .filter((c) => c && (c.labelEn || c.labelAr))
                .slice(0, 3)
            : [];
          return NextResponse.json({
            reply: parsed.reply.trim(),
            speechFriendlyReply:
              parsed.speechFriendlyReply?.trim() || stripMarkdown(parsed.reply),
            followUpChips: chips.length >= 2 ? chips : defaultFollowUps(accent),
          });
        }
      } catch {
        continue;
      }
    }

    return NextResponse.json(
      buildFallbackReply(message || "hello", isAr, accent, rawHistory.length)
    );
  } catch {
    return NextResponse.json(buildFallbackReply("hello", true, "msa", 0));
  }
}
