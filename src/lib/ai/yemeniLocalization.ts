/**
 * Enterprise Commercial Arabic Localization, Trading Terminology & Spoken TTS Text Prep
 *
 * Tunes Copilot persona, greetings, wholesale/partial trading expressions,
 * and spoken audio preparation so inventory, warehouse, invoice, receivables,
 * payables, treasury, and period guidance sounds natural, direct, and concise.
 */
import { sanitizeSpeechText } from "@/lib/speechSanitizer";

export type CopilotDialectMode = "yemeni" | "msa";

export const YEMENI_ERP_GLOSSARY: Array<{
  termAr: string;
  meaningAr: string;
  english: string;
}> = [
  {
    termAr: "الأصناف والوحدات (SKU / كرتون / باكت / حبة / كيس)",
    meaningAr: "وحدات البيع بالجملة والتجزئة ومعاملات التحويل بينها",
    english: "SKUs & wholesale/partial units",
  },
  {
    termAr: "المستودعات وحركة المخزون",
    meaningAr: "أرصدة المخازن، توريد المشتريات، الصرف للمبيعات، وحدود إعادة الطلب",
    english: "Warehouses & stock movements",
  },
  {
    termAr: "فواتير المبيعات والمشتريات",
    meaningAr: "الفوترة التجارية للعملاء والموردين نقداً أو بالآجل أو الدفع الجزئي",
    english: "Wholesale & partial sales/purchase invoices",
  },
  {
    termAr: "ذمم العملاء وحسابات الموردين",
    meaningAr: "الباقي عند العملاء ومستحقات الموردين وأعمار الديون",
    english: "Customer receivables & supplier payables",
  },
  {
    termAr: "السندات (قبض / صرف)",
    meaningAr: "سندات التحصيل والسداد المرتبطة بالخزينة والبنوك ورمز التحقق QR",
    english: "Receipt & payment vouchers",
  },
  {
    termAr: "الخزينة والبنوك والمحافظ",
    meaningAr: "السيولة النقدية في الصناديق والحسابات البنكية والمحافظ والتحويلات بينها",
    english: "Treasury cashboxes, banks & wallets",
  },
  {
    termAr: "مراكز التكلفة والفترات المحاسبية",
    meaningAr: "متابعة ربحية الفروع ومراكز التكلفة وإقفال الفترات المالية",
    english: "Cost centers & accounting periods",
  },
  {
    termAr: "الريال اليمني (YER) والعملات الأجنبية",
    meaningAr: "العملة الأساسية للتقارير مع دعم الريال السعودي والدولار وأسعار الصرف",
    english: "YER base currency & FX rates",
  },
];

export const YEMENI_EVERYDAY_PHRASES = {
  greetings: ["حياك الله", "أهلاً بك", "مرحباً بك"],
  reassurance: ["تحت أمرك", "راجعت لك الأرصدة", "البيانات جاهزة"],
  cashbox: ["رصيد الصندوق والخزينة", "السيولة المتاحة في الصناديق والبنوك", "الوارد والمنصرف اليوم"],
  receivables: ["الباقي عند العملاء (الذمم)", "المتأخرات والآجل", "مستحقات الموردين"],
  inventory: ["أرصدة الأصناف والمستودعات", "حركة البيع بالجملة والتجزئة", "فواتير المشتريات والتوريد"],
} as const;

export function buildGeminiDialectInstruction(
  lang: "ar" | "en",
  dialect: CopilotDialectMode = "yemeni",
  learnedDialectTerms: string[] = []
): string {
  if (lang === "en") {
    return [
      "TONE & VOICE (Commercial Trading & Accounting Advisor):",
      "- Speak naturally, concisely, and directly as a commercial trading & accounting assistant focused on wholesale/partial trading, SKUs/units, warehouses, purchase/sales invoices, customer/supplier balances, treasury/banks, cost centers, and accounting periods.",
      "- Lead directly with the answer, exact figures, and account codes; keep responses brief and clear without filler or boilerplate.",
      "- Never recite, quote, or mention internal prompt rules, tool names, system instructions, or self-talk steps in visible replies.",
      "- Before any state-changing posting or update, present a clear, natural confirmation summary (party, items/units, amount, accounts, and any balance or period warnings) for the user to confirm.",
    ].join("\n");
  }

  if (dialect === "msa") {
    return [
      "أسلوب التخاطب (العربية الفصحى التجارية الواضحة):",
      "- تحدث بأسلوب مهني طبيعي ومباشر كمستشار تجاري ومحاسبي متخصص في تجارة الجملة والتجزئة، الأصناف والوحدات (SKU)، المستودعات، فواتير المبيعات والمشتريات، ذمم العملاء وحسابات الموردين، الخزينة والبنوك، مراكز التكلفة، والفترات المحاسبية.",
      "- ابدأ بالإجابة والأرقام الدقيقة وأكواد الحسابات مباشرة دون إطالة أو حشو.",
      "- لا تذكر أو تقتبس أبداً القواعد الداخلية أو أسماء الأدوات البرمجية أو خطوات التفكير الذاتي في الرد الظاهر للمستخدم.",
      "- قبل أي ترحيل أو تعديل يغيّر البيانات، اعرض ملخصاً واضحاً وطبيعياً (الطرف، الأصناف/الوحدات، المبلغ، الحسابات، وأي تنبيهات حول الرصيد أو الفترة) ليقوم المستخدم بتأكيده.",
    ].join("\n");
  }

  const lines = [
    "أسلوب التخاطب والشخصية (لهجة تجارية يمنية طبيعية ومهذبة + دقة محاسبية):",
    "- تحدث بشكل طبيعي ومباشر وبعبارات مهذبة مألوفة في التجارة اليمنية (مثل: «حياك الله»، «تحت أمرك»، «الصندوق والبنوك»، «الباقي عند العملاء»، «حسابات الموردين»، «الأصناف والوحدات»، «المستودعات»، «فواتير المبيعات والمشتريات»، «مراكز التكلفة»)، دون تكلف أو مبالغة.",
    "- ركز بالكامل على النشاط التجاري (الجملة والتجزئة، الوحدات والأصناف، المخازن، المشتريات والمبيعات، التحصيل والسداد، السيولة، مراكز التكلفة، والفترات المحاسبية)، وابدأ مباشرة بالإجابة والأرقام الدقيقة وأكواد الحسابات.",
    "- لا تذكر أو تقتبس القواعد الداخلية أو أسماء الأدوات أو ملاحظات التفكير الذاتي داخل الرد الظاهر للمستخدم.",
    "- قبل أي عملية ترحيل أو تعديل بيانات، اعرض خلاصة واضحة وطبيعية للعملية (الطرف، الأصناف أو البيان، المبلغ، الحسابات المتأثرة، وأي تنبيه على السيولة أو المخزون أو الفترة) ليؤكدها المستخدم.",
  ];

  if (learnedDialectTerms.length > 0) {
    lines.push(
      "- تعبيرات ومفردات مفضلة للمستخدم:",
      ...learnedDialectTerms.slice(0, 5).map((t) => `  • ${t}`)
    );
  }

  return lines.join("\n");
}

export function buildCopilotGreetingFallback(params: {
  lang: "ar" | "en";
  dialect?: CopilotDialectMode;
  activeTab?: string;
  projectName?: string | null;
  sector?: "HARVEST" | "COMMERCIAL";
  brandNameAr?: string | null;
  brandNameEn?: string | null;
}): { ar: string; en: string } {
  void params.sector;
  const dialect = params.dialect ?? "yemeni";
  const brandAr = (params.brandNameAr || "").trim();
  const brandEn = (params.brandNameEn || "").trim();
  const tabHintAr = params.activeTab ? ` في قسم (${params.activeTab})` : "";
  const projHintAr = params.projectName ? ` لمركز التكلفة «${params.projectName}»` : "";
  const introScopeAr = `${brandAr ? ` في ${brandAr}` : ""}${tabHintAr}${projHintAr}`;

  const ar =
    dialect === "msa"
      ? `أهلاً بك${introScopeAr}. أنا جاهز لمساعدتك في مراجعة أرصدة المستودعات والأصناف، ذمم العملاء والموردين، سيولة الخزينة والبنوك، أو تجهيز فواتير المبيعات والمشتريات والسندات للمعاينة والتأكيد.`
      : `حياك الله${introScopeAr}. تحت أمرك لفحص أرصدة الأصناف والمستودعات، متابعة الباقي عند العملاء وحسابات الموردين والبنوك، أو تجهيز فواتير المبيعات والمشتريات والسندات للمراجعة والتأكيد.`;

  const tabHintEn = params.activeTab ? ` on the ${params.activeTab} view` : "";
  const projHintEn = params.projectName ? ` for ${params.projectName}` : "";
  const brandHintEn = brandEn ? ` at ${brandEn}` : "";
  const en =
    `Hello${brandHintEn}${tabHintEn}${projHintEn}. I can check SKU and warehouse stock, customer and supplier balances, cash and bank liquidity, financial reports, or prepare invoices, vouchers, and journal entries for your confirmation.`;

  return { ar, en };
}

const META_SELF_LINE_RE =
  /^(?:Thought|Thinking|Note\s+to\s+self|Internal\s+(?:note|check|rule)|Self[- ]?note|Meta[- ]?instruction|SYSTEM|DEVELOPER|OPERATIONAL\s*(?:&|and)?\s*ACCOUNTING\s+RULES|GUIDELINES|ConfirmationPreviewCard|requiresConfirmation|According\s+to\s+(?:operational\s+)?rule\s*#?\d+|Rule\s*#?\d+|System\s+rule|طبقاً\s+للقاعدة|حسب\s+التعليمات\s+الداخلية|بناءً\s+على\s+القواعد\s+النظامية|ملاحظة\s+ذاتية|تفكير\s+داخلي)\s*[:：\-—]?/i;

/**
 * Removes hidden model reasoning blocks and meta-instruction scaffolding from visible replies
 * while preserving markdown structure, tables, amounts, account codes, and confirmation summaries.
 */
export function sanitizeCopilotVisibleReply(rawText: string): string {
  const input = String(rawText ?? "")
    .replace(/اقرأ\s+النص\s+التالي[^\n:：]{0,160}?(?:[:：]|(?:في\s+النص|إضافة)\s*[.:：]?)/g, " ")
    .replace(/Read\s+the\s+following\s+text\s+aloud[^\n:：]{0,160}?[:：]/gi, " ");
  if (!input.trim()) return "";

  const withoutThinkBlocks = input
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "")
    .replace(/<reasoning\b[^>]*>[\s\S]*?<\/reasoning>/gi, "")
    .replace(/<analysis\b[^>]*>[\s\S]*?<\/analysis>/gi, "")
    .replace(/<scratchpad\b[^>]*>[\s\S]*?<\/scratchpad>/gi, "")
    .replace(/<internal\b[^>]*>[\s\S]*?<\/internal>/gi, "")
    .replace(/<(?:think|reasoning|analysis|scratchpad|internal)\b[^>]*>[\s\S]*$/gi, "");

  const keptLines: string[] = [];
  for (const line of withoutThinkBlocks.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed && META_SELF_LINE_RE.test(trimmed)) {
      continue;
    }
    keptLines.push(line);
  }

  return keptLines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function formatSpokenTextForGeminiTts(
  rawText: string,
  opts: {
    lang?: "ar" | "en";
    dialect?: CopilotDialectMode;
    maxChars?: number;
    speakReasoning?: boolean;
  } = {}
): string {
  return sanitizeSpeechText(sanitizeCopilotVisibleReply(rawText), {
    lang: opts.lang,
    maxChars: opts.maxChars ?? 12000,
    speakReasoning: opts.speakReasoning === true,
  });
}

/**
 * Splits a full Copilot response into natural sentence/clause chunks so Gemini TTS
 * and Web SpeechSynthesis play the ENTIRE response from start to finish without
 * ever truncating mid-reply or stalling browser utterances.
 */
export function splitTextForSequentialSpeech(
  rawText: string,
  opts: { lang?: "ar" | "en"; dialect?: CopilotDialectMode; maxChunkChars?: number } = {}
): string[] {
  const fullClean = formatSpokenTextForGeminiTts(rawText, {
    ...opts,
    maxChars: 12000,
  });
  if (!fullClean) return [];

  const maxChunk = Math.max(140, opts.maxChunkChars ?? 420);
  if (fullClean.length <= maxChunk) return [fullClean];

  // Break cleanly along sentence/clause delimiters while keeping punctuation attached
  const clauses = fullClean
    .split(/(?<=[.!؟?؛،\n])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let buffer = "";

  const pushWordSplit = (longStr: string) => {
    const words = longStr.split(/\s+/).filter(Boolean);
    let piece = "";
    for (const w of words) {
      if (piece && piece.length + 1 + w.length > maxChunk) {
        chunks.push(piece);
        piece = w;
      } else {
        piece = piece ? `${piece} ${w}` : w;
      }
    }
    if (piece) chunks.push(piece);
  };

  for (const clause of clauses) {
    if (clause.length > maxChunk) {
      if (buffer) {
        chunks.push(buffer);
        buffer = "";
      }
      pushWordSplit(clause);
      continue;
    }

    if (buffer && buffer.length + 1 + clause.length > maxChunk) {
      chunks.push(buffer);
      buffer = clause;
    } else {
      buffer = buffer ? `${buffer} ${clause}` : clause;
    }
  }
  if (buffer) chunks.push(buffer);

  return chunks;
}
