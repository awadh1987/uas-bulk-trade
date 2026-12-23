import { searchTenantCatalogTypeahead } from "@/lib/catalog/catalogSearchEngine";
import { resolveLineAmountPricing } from "@/lib/sales/amountPricingEngine";
import { buildPlatformCapabilitiesPromptBlock } from "@/lib/ai/platformCapabilities";
import { fmtNum } from "@/lib/formulas";

const KIOSK_AI_RATE_WINDOW_MS = 5 * 60_000;
const KIOSK_AI_MAX_REQUESTS_PER_WINDOW = 20;

const globalForKioskAi = globalThis as unknown as {
  __uasKioskAiRateBuckets?: Map<string, number[]>;
};

function getRateBuckets(): Map<string, number[]> {
  if (!globalForKioskAi.__uasKioskAiRateBuckets) {
    globalForKioskAi.__uasKioskAiRateBuckets = new Map();
  }
  return globalForKioskAi.__uasKioskAiRateBuckets;
}

export function checkKioskAiRateLimit(
  tenantSlug: string,
  deviceId: string,
  maxRequests = KIOSK_AI_MAX_REQUESTS_PER_WINDOW
): { allowed: boolean; remaining: number } {
  const key = `${tenantSlug.trim().toLowerCase()}::${deviceId.trim()}`;
  const now = Date.now();
  const cutoff = now - KIOSK_AI_RATE_WINDOW_MS;
  const buckets = getRateBuckets();
  const prev = (buckets.get(key) || []).filter((ts) => ts > cutoff);
  if (prev.length >= maxRequests) {
    buckets.set(key, prev);
    return { allowed: false, remaining: 0 };
  }
  prev.push(now);
  buckets.set(key, prev);
  return { allowed: true, remaining: Math.max(0, maxRequests - prev.length) };
}

export function resetKioskAiRateLimitForTests() {
  getRateBuckets().clear();
}

export interface KioskAiCatalogSuggestion {
  itemId: string;
  sku: string;
  nameAr: string;
  nameEn: string;
  unitCode: string;
  unitLabel: string;
  factorToBase: number;
  unitPrice: number;
  inStock: boolean;
  allowPartial: boolean;
  stepQty: number;
  minOrderQty: number;
  currency: string;
  pricingMode: "QTY" | "AMOUNT";
  requestedAmount: number | null;
  derivedQty: number | null;
  effectiveLineTotal: number | null;
  amountWarning: string | null;
}

export interface KioskCustomerAiReply {
  reply: string;
  source: "GEMINI" | "LOCAL_DETERMINISTIC";
  extractedAmount: number | null;
  searchTerms: string;
  suggestedItems: KioskAiCatalogSuggestion[];
  handoffSummary: string;
  suggestEscalate: boolean;
}

function normalizeArabicDigits(raw: string): string {
  return raw
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

export function parseKioskCustomerQuery(rawMessage: string): {
  extractedAmount: number | null;
  searchTerms: string;
} {
  const norm = normalizeArabicDigits(String(rawMessage || "").trim());
  let extractedAmount: number | null = null;

  // Match explicit amount patterns first (e.g., "بمبلغ 1500", "بـ 2500", "1500 ريال", "amount 1200", "for 500")
  const amountPatterns = [
    /(?:بمبلغ|مبلغ|بـ|بقيمة|بقيمه|amount|for|worth)\s*([0-9]+(?:[.,][0-9]+)?)/i,
    /([0-9]+(?:[.,][0-9]+)?)\s*(?:ريال|ر\.ي|yer|sar|usd|دولار)/i,
  ];
  for (const re of amountPatterns) {
    const m = norm.match(re);
    if (m?.[1]) {
      const n = Number(m[1].replace(",", "."));
      if (Number.isFinite(n) && n > 0) {
        extractedAmount = Math.round(n * 100) / 100;
        break;
      }
    }
  }

  // Strip numbers, punctuation, and conversational filler words to isolate product keywords
  const stopWords = new Set([
    "ابحث",
    "بحث",
    "عن",
    "اريد",
    "أريد",
    "ابغى",
    "أبغى",
    "ممكن",
    "لو",
    "سمحت",
    "بكم",
    "كم",
    "سعر",
    "مبلغ",
    "بمبلغ",
    "بقيمة",
    "بقيمه",
    "ريال",
    "يمني",
    "سعودي",
    "احسب",
    "حساب",
    "شراء",
    "اشتري",
    "أشتري",
    "بضاعة",
    "صنف",
    "اصناف",
    "أصناف",
    "متوفر",
    "هل",
    "يوجد",
    "عندكم",
    "في",
    "من",
    "على",
    "الى",
    "إلى",
    "بـ",
    "مع",
    "مساعدة",
    "موظف",
    "search",
    "find",
    "buy",
    "want",
    "need",
    "amount",
    "for",
    "price",
    "worth",
    "calculate",
    "how",
    "much",
    "item",
    "product",
    "yer",
    "sar",
    "usd",
    "please",
    "help",
  ]);

  const cleanedTokens = norm
    .replace(/[0-9]+(?:[.,][0-9]+)?/g, " ")
    .replace(/[؟?!.,،؛:()[\]{}"'\/\\-]+/g, " ")
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !stopWords.has(w.toLowerCase()));

  return {
    extractedAmount,
    searchTerms: cleanedTokens.join(" ").slice(0, 80),
  };
}

/**
 * Customer-safe, tenant-scoped kiosk AI assistant engine.
 * - Strictly ZERO internal cost/margin fields (`purchasePrice`, `avgUnitCostBase`, `minSellPrice`).
 * - Always produces a deterministic local catalog + `AMOUNT` partial quantity answer when
 *   Gemini is unconfigured, disabled, or unreachable.
 * - Never posts invoices or General Ledger entries.
 */
export async function runKioskCustomerAiAssist(params: {
  tenantSlug: string;
  deviceLabel: string;
  warehouseName?: string | null;
  message: string;
  lang?: "ar" | "en";
  currency?: string;
  disableGemini?: boolean;
}): Promise<KioskCustomerAiReply> {
  const cleanMsg = String(params.message || "").trim().slice(0, 600);
  const hasEnOnly = /[A-Za-z]/.test(cleanMsg) && !/[\u0600-\u06FF]/.test(cleanMsg);
  const lang: "ar" | "en" = params.lang === "en" || hasEnOnly ? "en" : "ar";
  const currency = (params.currency || "YER").trim().toUpperCase() || "YER";

  const { extractedAmount, searchTerms } = parseKioskCustomerQuery(cleanMsg);
  const wantsHumanHelp =
    /(?:موظف|كاشير|مساعدة\s+بشرية|مساعده\s+بشريه|تواصل\s+مع|مشكلة|مشاكل|لا\s+أعرف|لا\s+اعرف|staff|cashier|human|escalate|agent)/i.test(
      cleanMsg
    );

  // Strictly customer-safe commercial catalog search (ZERO cost/margin fields projected)
  const rawCatalog = await searchTenantCatalogTypeahead({
    tenantSlugWhere:
      params.tenantSlug === "default" ? "default" : { in: [params.tenantSlug, "default"] },
    query: searchTerms || cleanMsg.slice(0, 40),
    sectorType: "COMMERCIAL",
    limit: 6,
    allowEmptyQuery: !searchTerms,
  });

  const suggestedItems: KioskAiCatalogSuggestion[] = rawCatalog.items.slice(0, 5).map((it) => {
    const tier = it.unitTiers[0] || {
      unitCode: it.baseUnit.code,
      unitLabel: it.baseUnit.nameAr,
      multiplierToBase: 1,
      unitPrice: Number(it.retailPrice || it.wholesalePrice || 0),
      allowPartial: it.allowPartial !== false,
      stepQty: it.stepQty || 1,
      minOrderQty: it.minOrderQty || 1,
    };
    const unitPrice = Math.max(0, Number(tier.unitPrice || 0));
    const factorToBase = Math.max(0.0001, Number(tier.multiplierToBase || 1));
    const allowPartial = tier.allowPartial !== false;
    const stepQty = tier.stepQty && tier.stepQty > 0 ? tier.stepQty : 1;
    const minOrderQty = tier.minOrderQty && tier.minOrderQty > 0 ? tier.minOrderQty : 1;

    let pricingMode: "QTY" | "AMOUNT" = "QTY";
    let derivedQty: number | null = null;
    let effectiveLineTotal: number | null = null;
    let amountWarning: string | null = null;

    if (extractedAmount && extractedAmount > 0 && unitPrice > 0) {
      const calc = resolveLineAmountPricing({
        pricingMode: "AMOUNT",
        unitPrice,
        requestedAmount: extractedAmount,
        factorToBase,
        allowPartial,
        stepQty,
        minOrderQty,
      });
      if (calc.ok) {
        pricingMode = "AMOUNT";
        derivedQty = calc.derivedQty;
        effectiveLineTotal = calc.effectiveLineTotal;
      } else {
        amountWarning = calc.error;
      }
    }

    return {
      itemId: it.id,
      sku: it.sku,
      nameAr: it.nameAr,
      nameEn: it.nameEn || "",
      unitCode: tier.unitCode,
      unitLabel: tier.unitLabel,
      factorToBase,
      unitPrice,
      inStock: it.availableBaseQty > 0,
      allowPartial,
      stepQty,
      minOrderQty,
      currency,
      pricingMode,
      requestedAmount: pricingMode === "AMOUNT" ? extractedAmount : null,
      derivedQty,
      effectiveLineTotal,
      amountWarning,
    };
  });

  // Build deterministic local reply (always accurate, works offline without Gemini)
  let deterministicReply: string;
  if (lang === "en") {
    if (suggestedItems.length === 0) {
      deterministicReply =
        "I couldn't find an exact match in the published catalog. Try typing another item keyword or tap «Request Staff Help» so a counter assistant can step in immediately.";
    } else if (extractedAmount && extractedAmount > 0) {
      const lines = suggestedItems.slice(0, 3).map((s) =>
        s.pricingMode === "AMOUNT" && s.derivedQty !== null
          ? `• ${s.nameAr} (${s.unitLabel}): fixed price ${fmtNum(s.unitPrice)} ${currency} → for ${fmtNum(extractedAmount)} ${currency} you get ≈ ${fmtNum(s.derivedQty)} ${s.unitLabel}.`
          : `• ${s.nameAr} (${s.unitLabel}): ${fmtNum(s.unitPrice)} ${currency}${s.amountWarning ? ` (${s.amountWarning})` : ""}.`
      );
      deterministicReply = `Here is the AMOUNT-based calculation (catalog unit price unchanged):\n${lines.join("\n")}\nTap any item below to add it directly to your kiosk cart.`;
    } else {
      const lines = suggestedItems.slice(0, 4).map(
        (s) =>
          `• ${s.nameAr} (${s.unitLabel}) — ${fmtNum(s.unitPrice)} ${currency} (${s.inStock ? "Available" : "Check with counter"})`
      );
      deterministicReply = `Matching catalog items:\n${lines.join("\n")}\nTap any item below to add it to your cart, or ask for a specific amount (e.g. "for 1500").`;
    }
  } else if (suggestedItems.length === 0) {
    deterministicReply =
      "لم أجد صنفاً مطابقاً تماماً في الكتالوج المنشور حالياً. يمكنك تجربة كلمة بحث أخرى أو الضغط على «طلب مساعدة موظف» ليقوم الموظف بمساعدتك فوراً على هذه الشاشة.";
  } else if (extractedAmount && extractedAmount > 0) {
    const lines = suggestedItems.slice(0, 3).map((s) =>
      s.pricingMode === "AMOUNT" && s.derivedQty !== null
        ? `• ${s.nameAr} (${s.unitLabel}): سعر الكتالوج الثابت ${fmtNum(s.unitPrice)} ${currency} ← بمبلغ ${fmtNum(extractedAmount)} ${currency} تحصل على ≈ ${fmtNum(s.derivedQty)} ${s.unitLabel}.`
        : `• ${s.nameAr} (${s.unitLabel}): السعر ${fmtNum(s.unitPrice)} ${currency}${s.amountWarning ? ` — ${s.amountWarning}` : ""}.`
    );
    deterministicReply = `إليك حساب الشراء بالمبلغ مع الحفاظ على سعر الكتالوج الثابت:\n${lines.join("\n")}\nيمكنك الضغط على أي صنف بالأسفل لإضافته مباشرةً لسلتك.`;
  } else {
    const lines = suggestedItems.slice(0, 4).map(
      (s) =>
        `• ${s.nameAr} (${s.unitLabel}) — ${fmtNum(s.unitPrice)} ${currency} (${s.inStock ? "متوفر" : "راجع الكاشير"})`
    );
    deterministicReply = `إليك أقرب الأصناف المتوفرة في الكتالوج:\n${lines.join("\n")}\nاضغط على أي صنف لإضافته للسلة، أو اكتب مبلغاً محدداً (مثل: بمبلغ 1500 ريال) لحساب الكمية تلقائياً.`;
  }

  const handoffSummary = [
    `استفسار العميل: "${cleanMsg.slice(0, 140)}"`,
    extractedAmount ? `مبلغ مطلوب: ${fmtNum(extractedAmount)} ${currency}` : null,
    suggestedItems.length > 0
      ? `أصناف مقترحة: ${suggestedItems
          .slice(0, 3)
          .map((s) => s.nameAr)
          .join("، ")}`
      : "لم يتم العثور على صنف مطابق",
  ]
    .filter(Boolean)
    .join(" · ");

  const apiKey = params.disableGemini ? "" : (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return {
      reply: deterministicReply,
      source: "LOCAL_DETERMINISTIC",
      extractedAmount,
      searchTerms,
      suggestedItems,
      handoffSummary,
      suggestEscalate: wantsHumanHelp || suggestedItems.length === 0,
    };
  }

  // Optional Gemini phrasing polish using strictly customer-safe catalog slice (4.5s timeout + fallback)
  try {
    const systemText = [
      buildPlatformCapabilitiesPromptBlock({ audience: "kiosk_customer", lang }),
      `Screen: ${params.deviceLabel}${params.warehouseName ? ` | Warehouse: ${params.warehouseName}` : ""}`,
      "Reply concisely in 2-4 lines without markdown headings. Only reference items and prices from the provided SAFE_CATALOG_MATCHES JSON.",
    ].join("\n\n");

    const safeMatches = suggestedItems.map((s) => ({
      nameAr: s.nameAr,
      unitLabel: s.unitLabel,
      unitPrice: s.unitPrice,
      currency: s.currency,
      inStock: s.inStock,
      pricingMode: s.pricingMode,
      requestedAmount: s.requestedAmount,
      derivedQty: s.derivedQty,
      amountWarning: s.amountWarning,
    }));

    const model = process.env.UAS_GEMINI_FAST_MODEL?.trim() || "gemini-2.5-flash";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemText }] },
            contents: [
              {
                role: "user",
                parts: [
                  {
                    text: `Customer question: ${cleanMsg}\nSAFE_CATALOG_MATCHES: ${JSON.stringify(safeMatches)}`,
                  },
                ],
              },
            ],
            generationConfig: {
              temperature: 0.35,
              maxOutputTokens: 280,
            },
          }),
        }
      );
      if (resp.ok) {
        const json = (await resp.json().catch(() => null)) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        } | null;
        const aiText = json?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (aiText && aiText.length >= 8) {
          return {
            reply: aiText.slice(0, 900),
            source: "GEMINI",
            extractedAmount,
            searchTerms,
            suggestedItems,
            handoffSummary,
            suggestEscalate: wantsHumanHelp || suggestedItems.length === 0,
          };
        }
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Gracefully fall back to deterministic local catalog reply
  }

  return {
    reply: deterministicReply,
    source: "LOCAL_DETERMINISTIC",
    extractedAmount,
    searchTerms,
    suggestedItems,
    handoffSummary,
    suggestEscalate: wantsHumanHelp || suggestedItems.length === 0,
  };
}
