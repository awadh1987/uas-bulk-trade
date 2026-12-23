/**
 * Trading-YE — Teacher AI (المعلم الذكي) & Domain-Aligned Subagents
 *
 * Subagents:
 *  1. teacher_ai           — Guided Co-Pilot & step-by-step collaborator walkthroughs
 *  2. accounting_ledger    — General Ledger, COA, vouchers, trial balance & period locks
 *  3. inventory_warehouse  — Multi-unit/warehouse stock awareness, SKU imports, 5MB/15s media
 *  4. commercial_invoicing — Credit-limit & posting-gate checks, wholesale/retail pricing
 *  5. client_portal        — Scoped orders, statements, payment proofs & client walkthroughs
 */
import type { TabId } from "@/types/uas";
import { PLATFORM_CAPABILITIES_MANIFEST } from "./platformCapabilities";
import type {
  ArabicAccentId,
  TradingSubagentId,
  UnifiedActionChip,
  UnifiedContextEnvelope,
  UnifiedExecutionTrace,
  UnifiedFollowUpChip,
} from "./contextEnvelope";

export interface SubagentMeta {
  id: TradingSubagentId;
  labelAr: string;
  labelEn: string;
}

export const TRADING_SUBAGENTS: Record<TradingSubagentId, SubagentMeta> = {
  teacher_ai: {
    id: "teacher_ai",
    labelAr: "المعلم الذكي",
    labelEn: "Teacher AI",
  },
  accounting_ledger: {
    id: "accounting_ledger",
    labelAr: "المحاسبة والقيود",
    labelEn: "Accounting & Ledger",
  },
  inventory_warehouse: {
    id: "inventory_warehouse",
    labelAr: "المخزون والمستودعات",
    labelEn: "Inventory & Warehouse",
  },
  commercial_invoicing: {
    id: "commercial_invoicing",
    labelAr: "المبيعات والفوترة",
    labelEn: "Commercial & Invoicing",
  },
  client_portal: {
    id: "client_portal",
    labelAr: "بوابة العملاء",
    labelEn: "Client Portal",
  },
};

export interface TeacherPlanResult {
  handled: boolean;
  subagent: TradingSubagentId;
  replyAr: string;
  replyEn: string;
  followUpChips: UnifiedFollowUpChip[];
  actionChips: UnifiedActionChip[];
  executionTrace: UnifiedExecutionTrace;
}

const TEACHER_INTENT_RE =
  /(?:علمني|علّمني|شرح|اشرح|كيف\s+أ|كيف\s+ا|خطوة\s+بخطوة|خطوات|دليل|تعلّم|تعلم|معلم|المعلم|تدريب|استيراد\s+الأصناف|معرض\s+الصور|فيديو|5\s*ميجا|15\s*ثان|مساحة\s+العمل|بوابة\s+تأكيد|ويب\s*هوك|نطاق\s+مخصص|فك\s+ربط|عزل|teach|walkthrough|how\s+do\s+i|how\s+to|step[- ]?by[- ]?step|guide\s+me|tutorial|onboard|import\s+items|gallery|video|5\s*mb|15s|workspace\s+setup|webhook|hmac|custom\s+domain|dns|isolation|unlink)/i;

const LEDGER_RE =
  /(?:قيد|قيود|دفتر\s+الأستاذ|ميزان\s+المراجعة|خزينة|صندوق|بنك|سند|إقفال|تدقيق|محاسب|ledger|journal|voucher|trial\s+balance|treasury|audit|coa|period)/i;

const INVENTORY_RE =
  /(?:مخزون|مستودع|مخزن|صنف|أصناف|وحدات|كرتون|باكت|حبة|تحويل\s+مخزني|جرد|صور\s+الصنف|معرض|فيديو|sku|warehouse|stock|inventory|multi[- ]?unit|gallery|import)/i;

const COMMERCIAL_RE =
  /(?:فاتور|مبيعات|جملة|تجزئة|تسعير|حد\s+ائتمان|ائتمان|عميل|عملاء|عرض\s+سعر|طلب|invoice|sales|wholesale|retail|credit\s+limit|pricing|customer|order)/i;

const PORTAL_RE =
  /(?:بوابة\s+العملاء|كشف\s+حسابي|طلباتي|مدفوعاتي|دفعاتي|client\s+portal|my\s+orders|my\s+statement|my\s+payments)/i;

export function classifyTradingSubagent(
  message: string,
  envelope: UnifiedContextEnvelope,
  explicitSubagent?: TradingSubagentId
): { subagent: TradingSubagentId; deniedRequested?: TradingSubagentId } {
  const allowed = new Set(envelope.allowedSubagents);
  if (explicitSubagent) {
    if (allowed.has(explicitSubagent)) return { subagent: explicitSubagent };
    return { subagent: "teacher_ai", deniedRequested: explicitSubagent };
  }

  const text = message || "";
  if (TEACHER_INTENT_RE.test(text)) {
    return { subagent: "teacher_ai" };
  }
  if (PORTAL_RE.test(text) || envelope.actorType === "client") {
    if (allowed.has("client_portal")) return { subagent: "client_portal" };
    return { subagent: "teacher_ai", deniedRequested: "client_portal" };
  }
  if (INVENTORY_RE.test(text)) {
    if (allowed.has("inventory_warehouse")) return { subagent: "inventory_warehouse" };
    return { subagent: "teacher_ai", deniedRequested: "inventory_warehouse" };
  }
  if (COMMERCIAL_RE.test(text)) {
    if (allowed.has("commercial_invoicing")) return { subagent: "commercial_invoicing" };
    return { subagent: "teacher_ai", deniedRequested: "commercial_invoicing" };
  }
  if (LEDGER_RE.test(text)) {
    if (allowed.has("accounting_ledger")) return { subagent: "accounting_ledger" };
    return { subagent: "teacher_ai", deniedRequested: "accounting_ledger" };
  }
  return { subagent: allowed.has("teacher_ai") ? "teacher_ai" : envelope.allowedSubagents[0] || "teacher_ai" };
}

export function buildContextGroundedChips(
  envelope: UnifiedContextEnvelope,
  accent: ArabicAccentId
): { followUpChips: UnifiedFollowUpChip[]; actionChips: UnifiedActionChip[] } {
  const screen = (envelope.activeScreen || "dashboard").toLowerCase();

  if (envelope.actorType === "visitor") {
    return {
      followUpChips: [
        {
          labelAr: "جولة المعلم الذكي خطوة بخطوة",
          labelEn: "Teacher AI walkthrough",
          promptAr: "علّمني خطوة بخطوة كيف أبدأ العمل على منصة Trading-YE وأدير مساحة العمل.",
          promptEn: "Walk me step by step through starting on Trading-YE and managing a workspace.",
          subagent: "teacher_ai",
        },
        {
          labelAr: "مخزون الجملة والوحدات المتعددة",
          labelEn: "Multi-unit wholesale stock",
          promptAr: "اشرح لي كيف تدير المنصة وحدات الجملة والتجزئة والمستودعات المتعددة.",
          promptEn: "Explain how multi-unit wholesale/retail stock and warehouses work.",
          subagent: "teacher_ai",
        },
        accent === "msa"
          ? {
              labelAr: "تحدث باللهجة الصنعانية",
              labelEn: "Switch to Yemeni Arabic",
              promptAr: "كلّمني باللهجة اليمنية الصنعانية واشرح لي كيف أجهز أول فاتورة جملة.",
              promptEn: "Explain wholesale invoicing in Yemeni Sana'ani Arabic.",
              accentSwitch: "ye-sanaani",
              subagent: "teacher_ai",
            }
          : {
              labelAr: "الصور والفيديو (5MB / 15s)",
              labelEn: "Item gallery & 15s video",
              promptAr: "كيف أضيف معرض صور وفيديو عالي الدقة (5 ميجا / 15 ثانية) للأصناف؟",
              promptEn: "How do I manage multi-image galleries and 5 MB / 15s HD videos for items?",
              subagent: "teacher_ai",
            },
      ],
      actionChips: [
        {
          id: "vis_portal",
          kind: "open_screen",
          labelAr: "فتح بوابة العملاء",
          labelEn: "Open Client Portal",
          targetRoute: "/client/portal",
        },
        {
          id: "vis_next",
          kind: "next_step",
          labelAr: "الخطوة التالية: إعداد مساحة العمل",
          labelEn: "Next step: Workspace setup",
          promptAr: "علّمني الخطوة التالية لإعداد مساحة العمل واستيراد الأصناف.",
          promptEn: "Teach me the next step for workspace setup and importing items.",
        },
      ],
    };
  }

  if (envelope.actorType === "client") {
    return {
      followUpChips: [
        {
          labelAr: "متابعة طلباتي وفواتيري",
          labelEn: "Track my orders & bills",
          promptAr: "علّمني كيف أتابع طلباتي وفواتيري وكشف حسابي في بوابة العملاء.",
          promptEn: "Guide me through checking my orders, invoices, and statement in the Client Portal.",
          subagent: "client_portal",
        },
        {
          labelAr: "رفع إثبات الدفع والمرفقات",
          labelEn: "Upload payment proof",
          promptAr: "كيف أرفع إثبات الدفع أو صور الطلب بدقة عالية داخل البوابة؟",
          promptEn: "How do I upload payment proofs or high-quality media in the Client Portal?",
          subagent: "teacher_ai",
        },
        {
          labelAr: "الحد الائتماني والعملات",
          labelEn: "Credit limit & currencies",
          promptAr: "اشرح لي كيف أقرأ الحد الائتماني المتاح والفواتير بالريال والسعودي والدولار.",
          promptEn: "Explain how my available credit limit and YER/SAR/USD invoices work.",
          subagent: "client_portal",
        },
      ],
      actionChips: [
        {
          id: "cli_orders",
          kind: "open_screen",
          labelAr: "فتح شاشة الطلبات",
          labelEn: "Open Orders",
          targetRoute: "/client/portal",
        },
        {
          id: "cli_next",
          kind: "next_step",
          labelAr: "الخطوة التالية: مراجعة كشف الحساب",
          labelEn: "Next step: Check statement",
          promptAr: "اشرح لي خطوة بخطوة قراءة كشف الحساب والدفعات المفتوحة.",
          promptEn: "Walk me step by step through reading my account statement and open bills.",
        },
      ],
    };
  }

  // Workspace Operator / Admin / Super Admin — re-grounded by active screen!
  if (screen === "inventory" || screen === "procurement") {
    return {
      followUpChips: [
        {
          labelAr: "استيراد الأصناف والوحدات",
          labelEn: "Import SKUs & multi-units",
          promptAr: "علّمني خطوة بخطوة استيراد الأصناف وضبط وحدات الكرتون والباكت والحبة والمستودعات.",
          promptEn: "Walk me step by step through importing SKUs, carton/pack/piece units, and warehouses.",
          subagent: "teacher_ai",
        },
        {
          labelAr: "معرض الصور وفيديو 5MB / 15s",
          labelEn: "Gallery & 5MB/15s video",
          promptAr: "علّمني كيفية رفع معرض الصور وفيديو 5 ميجا / 15 ثانية HD للصنف.",
          promptEn: "Teach me how to upload multi-image galleries and 5 MB / 15s HD-first item videos.",
          subagent: "teacher_ai",
        },
        {
          labelAr: "فحص أرصدة المستودعات",
          labelEn: "Check warehouse stock",
          promptAr: "افحص أرصدة الأصناف والوحدات عبر المستودعات ونبّهني بالنواقص.",
          promptEn: "Check multi-unit stock balances across warehouses and flag low-stock items.",
          subagent: "inventory_warehouse",
        },
      ],
      actionChips: [
        {
          id: "inv_open_sales",
          kind: "open_screen",
          labelAr: "فتح شاشة المبيعات",
          labelEn: "Open Sales",
          targetTab: "sales",
          targetRoute: "/sales",
        },
        {
          id: "inv_next",
          kind: "next_step",
          labelAr: "الخطوة التالية: تسعير الجملة والتجزئة",
          labelEn: "Next step: Wholesale pricing",
          promptAr: "علّمني الخطوة التالية: ضبط أسعار الجملة والتجزئة وربط الصنف بالفوترة.",
          promptEn: "Teach me the next step: setting wholesale/retail pricing and linking SKUs to invoicing.",
        },
      ],
    };
  }

  if (screen === "sales" || screen === "commercial" || screen === "customers") {
    return {
      followUpChips: [
        {
          labelAr: "فحص الحد الائتماني قبل الفاتورة",
          labelEn: "Credit limit & posting check",
          promptAr: "علّمني كيف أتحقق من الحد الائتماني للعميل وأسعار الجملة قبل تجهيز الفاتورة وبوابة التأكيد.",
          promptEn: "Teach me how to check customer credit limits and wholesale pricing before invoice confirmation.",
          subagent: "teacher_ai",
        },
        {
          labelAr: "تجهيز مسودة فاتورة (بوابة تأكيد)",
          labelEn: "Prefill invoice draft",
          promptAr: "جهّز لي مسودة فاتورة مبيعات بالآجل مع فحص المخزون والحد الائتماني قبل الترحيل.",
          promptEn: "Prefill a credit sales invoice draft with stock & credit-limit checks before posting.",
          subagent: "commercial_invoicing",
        },
        {
          labelAr: "مراجعة ذمم العملاء",
          labelEn: "Review customer receivables",
          promptAr: "أعرض لي ملخص ذمم العملاء والمتأخرات حسب العملة.",
          promptEn: "Show me a summary of customer receivables and overdue balances by currency.",
          subagent: "accounting_ledger",
        },
      ],
      actionChips: [
        {
          id: "sal_open_inv",
          kind: "open_screen",
          labelAr: "فتح المخزون والمستودعات",
          labelEn: "Open Inventory",
          targetTab: "inventory",
          targetRoute: "/inventory",
        },
        ...(envelope.canDraftFinancials
          ? [
              {
                id: "sal_prefill",
                kind: "prefill_draft" as const,
                labelAr: "تجهيز مسودة فاتورة",
                labelEn: "Prefill invoice draft",
                promptAr: "جهّز مسودة فاتورة مبيعات نقدية جديدة للمعاينة عبر بوابة تأكيد القيود.",
                promptEn: "Prefill a new cash sales invoice draft for preview via the posting confirmation gate.",
                requiresConfirmation: true,
              },
            ]
          : []),
        {
          id: "sal_next",
          kind: "next_step",
          labelAr: "الخطوة التالية: سند القبض",
          labelEn: "Next step: Receipt voucher",
          promptAr: "علّمني الخطوة التالية: إصدار سند قبض وربطه بالخزينة والفاتورة.",
          promptEn: "Teach me the next step: issuing a receipt voucher linked to treasury and invoice.",
        },
      ],
    };
  }

  // Default ERP screen (dashboard / accounting / ledger / treasury / reports / system)
  return {
    followUpChips: [
      {
        labelAr: "دليل المعلم الذكي خطوة بخطوة",
        labelEn: "Teacher AI guided tour",
        promptAr: "علّمني خطوة بخطوة تشغيل المنصة: مساحة العمل، الأصناف، الوسائط، والفواتير.",
        promptEn: "Give me a step-by-step Teacher AI guide: workspace, SKUs, media, and invoices.",
        subagent: "teacher_ai",
      },
      {
        labelAr: "فحص السيولة والذمم والمخزون",
        labelEn: "Check cash, AR & stock",
        promptAr: "أعطني ملخص السيولة في الخزينة وذمم العملاء وحالة المخزون في المستودعات.",
        promptEn: "Summarize treasury liquidity, customer receivables, and multi-warehouse stock.",
        subagent: "accounting_ledger",
      },
      {
        labelAr: "تجهيز قيد أو فاتورة (مع تأكيد)",
        labelEn: "Draft entry/invoice (gated)",
        promptAr: "جهّز لي مسودة سند قبض أو فاتورة مبيعات مع عرض بوابة تأكيد القيود قبل الترحيل.",
        promptEn: "Prepare a receipt voucher or sales invoice draft with the confirmation gate before posting.",
        subagent: "commercial_invoicing",
      },
    ],
    actionChips: [
      {
        id: "erp_open_sales",
        kind: "open_screen",
        labelAr: "فتح المبيعات والفوترة",
        labelEn: "Open Sales",
        targetTab: "sales",
        targetRoute: "/sales",
      },
      {
        id: "erp_open_inv",
        kind: "open_screen",
        labelAr: "فتح المخزون والمستودعات",
        labelEn: "Open Inventory",
        targetTab: "inventory",
        targetRoute: "/inventory",
      },
      {
        id: "erp_next",
        kind: "next_step",
        labelAr: "الخطوة التالية: المعلم الذكي",
        labelEn: "Next step: Teacher AI",
        promptAr: "علّمني خطوة بخطوة كيفية استيراد الأصناف وتجهيز معرض الصور وفيديو 15 ثانية.",
        promptEn: "Teach me step by step how to import items and manage photo galleries + 15s videos.",
      },
    ],
  };
}

export function buildTeacherWalkthrough(
  message: string,
  envelope: UnifiedContextEnvelope
): TeacherPlanResult {
  const lower = (message || "").toLowerCase();
  const isKioskOps =
    /كشك|شاشات|شاشة\s+الكشك|مراقبة\s+مباشر|بث\s+مرئي|webrtc|تحكم\s+عن\s+ب|مؤشر\s+مشترك|صيانة\s+الشاش|الشراء\s+بالمبلغ|kiosk|shadow|takeover|shared\s+cursor|maintenance\s+mode|warehouse\s+binding|amount[- ]based/.test(
      lower
    );
  const isMedia = /صور|معرض|فيديو|5\s*ميجا|15\s*ثان|gallery|video|media|5\s*mb|15s/.test(lower);
  const isImport = /استيراد|أصناف|صنف|وحدات|كرتون|مستودع|import|sku|unit|warehouse/.test(lower);
  const isInvoice = /فاتور|بيع|جملة|تجزئة|ائتمان|بوابة\s+تأكيد|سند|invoice|credit|posting|order/.test(lower);
  const isWorkspace = /مساحة\s+العمل|حساب|صلاحيات|إعداد|workspace|slug|account|setup|onboard/.test(lower);
  const isClient = envelope.actorType === "client" || /بوابة\s+العملاء|كشف\s+حساب|client\s+portal/.test(lower);

  const isYemeni = envelope.dialect !== "msa";
  const openerAr = isYemeni ? "حياك الله يا غالي، نمشي فيها مع بعض خطوة بخطوة:" : "أهلاً بك، لنمشِ معاً خطوة بخطوة:";

  if (envelope.actorType === "visitor") {
    const replyAr = `${openerAr}\n\n**دليل المعلم الذكي للبدء في Trading-YE (${envelope.workspaceLabel}):**\n1. **إدارة مساحة العمل (\`<slug>\`):** لكل شركة مساحة عمل مستقلة برابط فرعي خاص، عملات متعددة (\`YER / SAR / USD\`)، وصلاحيات فريق واضحة.\n2. **الأصناف والوحدات المتعددة:** استورد الأصناف (Excel/CSV) مع وحدات الجملة والتجزئة (**كرتون / باكت / حبة / كيس**) ومعاملات التحويل التلقائية عبر المستودعات.\n3. **معرض الصور والفيديو الذكي:** أضف عدة صور للصنف وفيديو عالي الدقة بضغط تلقائي (**حد 5 ميجابايت / 15 ثانية HD-first**) ليظهر بوضوح في بوابة العملاء.\n4. **الفواتير وبوابة تأكيد القيود:** كل فاتورة أو قيد يُراجع أولاً في **بوابة تأكيد القيود** (مع فحص المخزون والحد الائتماني) ولا يُرحّل تلقائياً أبداً.\n\nتحب نبدأ بتجربة **بوابة العملاء** أم نشرح **إعداد مساحة العمل والمخزون** بالتفصيل؟`;
    const replyEn = `Glad to walk through this with you step by step!\n\n**Teacher AI Guide — Getting Started on Trading-YE (${envelope.workspaceLabel}):**\n1. **Workspace Setup (\`<slug>\`):** Each business runs an isolated workspace with multi-currency support (\`YER / SAR / USD\`) and role-scoped access.\n2. **Multi-Unit Catalog & Warehouses:** Import SKUs (Excel/CSV) with wholesale/partial units (**carton / pack / piece / bag**) and live warehouse stock.\n3. **Item Gallery & 5 MB / 15s HD Video:** Attach multi-image galleries plus compressed **5 MB / 15s HD-first** product videos for clean catalog previews.\n4. **Invoicing with Confirmation Gate:** Every invoice or ledger draft stops at the **Posting Confirmation Gate** (checking stock & credit limits) before committing.\n\nWould you like to explore the **Client Portal** next or dive into **multi-unit warehouse setup**?`;
    const chips = buildContextGroundedChips(envelope, envelope.dialect);
    return {
      handled: true,
      subagent: "teacher_ai",
      replyAr,
      replyEn,
      followUpChips: chips.followUpChips,
      actionChips: chips.actionChips,
      executionTrace: {
        intent: "teacher_guided_onboarding",
        subagent: "teacher_ai",
        subagentLabelAr: TRADING_SUBAGENTS.teacher_ai.labelAr,
        subagentLabelEn: TRADING_SUBAGENTS.teacher_ai.labelEn,
        targetRouteOrModal: envelope.activeRoute,
        parameters: { topic: isMedia ? "media" : isImport ? "import" : isInvoice ? "invoice" : "overview", role: envelope.actorType },
        safetyTier: "guided_walkthrough",
        identityScope: `${envelope.displayRoleEn} (${envelope.actorType})`,
        workspaceScope: `${envelope.workspaceLabel} · ${envelope.activeScreen}`,
      },
    };
  }

  if (isClient && envelope.actorType === "client") {
    const replyAr = `${openerAr}\n\n**دليل المعلم الذكي — بوابة العملاء (${envelope.workspaceLabel}):**\n1. **تصفّح الأصناف والوسائط:** افتح الكتالوج لمعاينة صور الأصناف وفيديوهات **15 ثانية HD** ووحدات الجملة والتجزئة المتاحة.\n2. **إنشاء طلب جديد:** اختر الصنف والوحدة والكمية وتأكد من رصيدك والحد الائتماني المتاح قبل إرسال الطلب.\n3. **كشف الحساب وإثبات الدفع:** من قسم **المدفوعات وكشف الحساب** يمكنك مراجعة فواتيرك (\`${envelope.currency}\`) ورفع صورة الحوالة أو سند السداد بأمان.\n\nهل تريد الانتقال مباشرة إلى **شاشة الطلبات** أم مراجعة **الحد الائتماني**؟`;
    const replyEn = `Let's walk through your **Client Portal** on **${envelope.workspaceLabel}** together:\n\n1. **Browse Catalog & Media:** Inspect item photo galleries, **5 MB / 15s HD-first** videos, and available wholesale/partial units.\n2. **Place an Order:** Choose SKU, unit, and quantity while checking your live available credit limit.\n3. **Statement & Payment Proofs:** Open **Payments & Statement** to review your invoices (\`${envelope.currency}\`) and attach transfer receipts safely.\n\nWant to jump straight to **Orders** or review your **statement steps** next?`;
    const chips = buildContextGroundedChips(envelope, envelope.dialect);
    return {
      handled: true,
      subagent: "teacher_ai",
      replyAr,
      replyEn,
      followUpChips: chips.followUpChips,
      actionChips: chips.actionChips,
      executionTrace: {
        intent: "teacher_client_portal_walkthrough",
        subagent: "teacher_ai",
        subagentLabelAr: TRADING_SUBAGENTS.teacher_ai.labelAr,
        subagentLabelEn: TRADING_SUBAGENTS.teacher_ai.labelEn,
        targetRouteOrModal: "/client/portal",
        parameters: { topic: "client_portal", currency: envelope.currency },
        safetyTier: "guided_walkthrough",
        identityScope: `${envelope.displayRoleEn} (${envelope.actorType})`,
        workspaceScope: `${envelope.workspaceLabel} · client-portal`,
      },
    };
  }

  if (isKioskOps && envelope.actorType !== "client") {
    const ver = PLATFORM_CAPABILITIES_MANIFEST.manifestVersion;
    const replyAr = `${openerAr}\n\n**دليل قدرات الكشك المباشرة والتحكم عن بُعد (\`${ver}\`):**\n1. **جدار الشاشات والمراقبة المباشرة (\`/api/sales/kiosk-live\`):** افتح **المبيعات ← بوابة العملاء الحضورية** لعرض شريط **شاشات الكشك المباشرة** عبر بث SSE فوري مع تقنيع بيانات العميل (PII) في وضع المشاهدة.\n2. **البث المرئي (WebRTC / لقطات Canvas مقنّعة) والمؤشر المشترك:** يعمل اختيارياً (Opt-In) فقط أثناء فتح اللوحة، ويسمح بعقد استحواذ متفائل (\`409 LEASE_HELD\` عند التعارض) مع مؤشر الموظف وحلقات النقر.\n3. **إدارة الشاشات والصحة والمستودعات (\`/api/sales/gate-queue\`):** يدعم تحديث الكتالوج عن بُعد (\`KIOSK_DEVICE_RELOAD\`)، قفل الصيانة (\`KIOSK_DEVICE_LOCK\`)، سياسات البث/التحكم/الذكاء الاصطناعي (\`KIOSK_DEVICE_POLICY_UPDATE\`)، وربط كل شاشة بمستودعها (\`KIOSK_DEVICE_WAREHOUSE_CHANGE\`).\n4. **الشراء الجزئي بالمبلغ (\`AMOUNT\`):** يحسب الكمية المشتقة دون تغيير سعر الكتالوج ويسمح بنسخ السلة لمسودة بيع مباشر (\`CLONE_TO_DIRECT_SALES\`) مع فحص \`StockBucket.availableBaseQty\`.`;
    const replyEn = `Here is the live Kiosk & Screens Operations guide (\`${ver}\`):\n\n1. **CCTV Kiosk Wall & Live Shadow (\`/api/sales/kiosk-live\`):** Open **Sales → Walk-In Gate Queue** to monitor live kiosks over tenant-scoped SSE with PII masking in read-only shadow.\n2. **Opt-In Visual Mirror (WebRTC / Masked Canvas) & Shared Cursor:** Streams only while authorized staff view the screen, with optimistic takeover leases (\`409 LEASE_HELD\` on conflict) and live pointer/click ripples.\n3. **Screen Controls, Health & Warehouse Binding (\`/api/sales/gate-queue\`):** Supports remote catalog/page reload (\`KIOSK_DEVICE_RELOAD\`), maintenance lock (\`KIOSK_DEVICE_LOCK\`), per-screen policies (\`allowVisualMirror\`, \`allowStaffTakeover\`, \`allowKioskAi\`), and warehouse binding (\`KIOSK_DEVICE_WAREHOUSE_CHANGE\`).\n4. **Amount-Based Partial Purchasing (\`AMOUNT\`):** Derives quantity while preserving immutable catalog \`unitPrice\` and supports decoupled \`CLONE_TO_DIRECT_SALES\` handoff.`;
    return {
      handled: true,
      subagent: "teacher_ai",
      replyAr,
      replyEn,
      followUpChips: buildContextGroundedChips({ ...envelope, activeScreen: "sales" }, envelope.dialect).followUpChips,
      actionChips: [
        {
          id: "t_open_sales_kiosk",
          kind: "open_screen",
          labelAr: "فتح بوابة العملاء والشاشات",
          labelEn: "Open Sales & Kiosk Wall",
          targetTab: "sales",
          targetRoute: "/sales",
        },
      ],
      executionTrace: {
        intent: "teacher_kiosk_operations_guide",
        subagent: "teacher_ai",
        subagentLabelAr: TRADING_SUBAGENTS.teacher_ai.labelAr,
        subagentLabelEn: TRADING_SUBAGENTS.teacher_ai.labelEn,
        targetRouteOrModal: "/sales",
        parameters: { manifestVersion: ver, topic: "kiosk_live_shadow_and_controls" },
        safetyTier: "guided_walkthrough",
        identityScope: `${envelope.displayRoleEn} (${envelope.actorType})`,
        workspaceScope: `${envelope.workspaceLabel} · sales`,
      },
    };
  }

  if (isMedia) {
    const replyAr = `${openerAr}\n\n**دليل المعلم الذكي — معرض الصور وفيديو 5 ميجا / 15 ثانية HD:**\n1. **افتح شاشة المخزون والأصناف** واختر الصنف أو أضف صنفاً جديداً.\n2. **معرض الصور المتعددة:** ارفع صور العبوة والكرتون والتفاصيل؛ يتم ضغط الصور تلقائياً لسرعة التحميل.\n3. **فيديو HD-first (5 MB / 15s):** أضف مقطعاً تعريفياً حتى **15 ثانية** وبحجم أقصى **5 ميجابايت**؛ الأداة تحافظ على وضوح التفاصيل التجارية وتعرضه في الكتالوج وبوابة العملاء.\n4. **المعاينة والحفظ:** راجع الغلاف الرئيسي للصنف ثم اضغط حفظ.\n\nأفتح لك شاشة **المخزون والأصناف** الآن لتجربتها مباشرة؟`;
    const replyEn = `Let's set up rich item media step by step:\n\n1. **Open Inventory & Items** and select an existing SKU or create a new one.\n2. **Multi-Image Gallery:** Upload carton, pack, and close-up photos — automatic compression keeps pages fast.\n3. **5 MB / 15s HD-First Video:** Attach a crisp product clip up to **15 seconds / 5 MB** so wholesale buyers verify packaging quality immediately.\n4. **Set Cover & Save:** Pick the primary thumbnail and save.\n\nShall I open **Inventory** so you can try it now?`;
    return {
      handled: true,
      subagent: "teacher_ai",
      replyAr,
      replyEn,
      followUpChips: buildContextGroundedChips({ ...envelope, activeScreen: "inventory" }, envelope.dialect).followUpChips,
      actionChips: [
        {
          id: "t_open_inv_media",
          kind: "open_screen",
          labelAr: "فتح شاشة المخزون",
          labelEn: "Open Inventory",
          targetTab: "inventory",
          targetRoute: "/inventory",
        },
        {
          id: "t_next_pricing",
          kind: "next_step",
          labelAr: "الخطوة التالية: أسعار الجملة والفوترة",
          labelEn: "Next step: Pricing & invoicing",
          promptAr: "علّمني الخطوة التالية: ضبط أسعار الجملة والتجزئة وتجهيز أول فاتورة عبر بوابة التأكيد.",
          promptEn: "Teach me the next step: wholesale/retail pricing and drafting an invoice via the confirmation gate.",
        },
      ],
      executionTrace: {
        intent: "teacher_item_media_guide",
        subagent: "teacher_ai",
        subagentLabelAr: TRADING_SUBAGENTS.teacher_ai.labelAr,
        subagentLabelEn: TRADING_SUBAGENTS.teacher_ai.labelEn,
        targetRouteOrModal: "tab:inventory",
        parameters: { maxVideoMb: 5, maxVideoSec: 15, workspace: envelope.workspaceLabel },
        safetyTier: "guided_walkthrough",
        identityScope: `${envelope.displayRoleEn} (${envelope.actorType})`,
        workspaceScope: `${envelope.workspaceLabel} · ${envelope.activeScreen}`,
      },
    };
  }

  if (isImport) {
    const replyAr = `${openerAr}\n\n**دليل المعلم الذكي — استيراد الأصناف والوحدات المتعددة والمستودعات:**\n1. **تجهيز ملف الأصناف:** من شاشة **المخزون والمستودعات** استخدم استيراد Excel/CSV أو الإضافة السريعة.\n2. **تعدد الوحدات (جملة/تجزئة):** عرّف الوحدة الأساسية (حبة/كيس) والوحدات الأعلى (باكت/كرتون) مع معامل التحويل وسعر الجملة وسعر التجزئة.\n3. **توزيع المستودعات:** اربط الرصيد الافتتاحي بكل مستودع مع حد إعادة الطلب لتصلك التنبيهات قبل النفاد.\n4. **التحقق بالمعلم الذكي:** بعد الإدخال يمكنك سؤالي عن رصيد أي صنف عبر كل المستودعات فوراً.\n\nنفتح شاشة **المخزون** أم نكمل إلى **معرض الصور والفيديو**؟`;
    const replyEn = `Here is the clean step-by-step flow for importing SKUs and multi-unit warehouses:\n\n1. **Open Inventory & Warehouses** and launch Excel/CSV import or quick SKU creation.\n2. **Multi-Unit Conversions:** Define the base unit (piece/bag) plus wholesale tiers (pack/carton) with conversion factors and wholesale/retail price lists.\n3. **Multi-Warehouse Allocation:** Assign opening stock per warehouse and set reorder thresholds.\n4. **Instant Verification:** Ask me anytime to cross-check stock across all warehouses.\n\nReady to open **Inventory** or move to **Item Media (5 MB / 15s)**?`;
    return {
      handled: true,
      subagent: "teacher_ai",
      replyAr,
      replyEn,
      followUpChips: buildContextGroundedChips({ ...envelope, activeScreen: "inventory" }, envelope.dialect).followUpChips,
      actionChips: [
        {
          id: "t_open_inv",
          kind: "open_screen",
          labelAr: "فتح المخزون والمستودعات",
          labelEn: "Open Inventory",
          targetTab: "inventory",
          targetRoute: "/inventory",
        },
        {
          id: "t_next_media",
          kind: "next_step",
          labelAr: "الخطوة التالية: الصور والفيديو",
          labelEn: "Next step: Gallery & video",
          promptAr: "علّمني الخطوة التالية: رفع معرض الصور وفيديو 5 ميجا / 15 ثانية للأصناف.",
          promptEn: "Teach me the next step: uploading item galleries and 5 MB / 15s HD videos.",
        },
      ],
      executionTrace: {
        intent: "teacher_inventory_import_guide",
        subagent: "teacher_ai",
        subagentLabelAr: TRADING_SUBAGENTS.teacher_ai.labelAr,
        subagentLabelEn: TRADING_SUBAGENTS.teacher_ai.labelEn,
        targetRouteOrModal: "tab:inventory",
        parameters: { units: envelope.units.join("/"), workspace: envelope.workspaceLabel },
        safetyTier: "guided_walkthrough",
        identityScope: `${envelope.displayRoleEn} (${envelope.actorType})`,
        workspaceScope: `${envelope.workspaceLabel} · ${envelope.activeScreen}`,
      },
    };
  }

  if (isInvoice) {
    const replyAr = `${openerAr}\n\n**دليل المعلم الذكي — إتمام فواتير الجملة والتجزئة بأمان:**\n1. **اختيار العميل ونوع التسعير:** من شاشة **المبيعات والفوترة** حدد العميل ووضع التسعير (**جملة** أو **تجزئة**) والعملة (\`${envelope.currency}\` / SAR / USD).\n2. **فحص المخزون والحد الائتماني:** قبل الترحيل أتحقق لك من توفر الكمية في المستودع المختار وعدم تجاوز الحد الائتماني للعميل.\n3. **بوابة تأكيد القيود (إلزامية):** عند تجهيز أي مسودة فاتورة أو سند، تظهر لك بطاقة معاينة كاملة للأصناف والقيود المحاسبية — **ولا يتم الترحيل أبداً إلا بعد ضغطك على تأكيد وترحيل**.\n\nتحب أفتح لك شاشة **المبيعات** أم أجهّز لك **مسودة فاتورة للمعاينة** الآن؟`;
    const replyEn = `Let's complete a wholesale/retail invoice safely step by step:\n\n1. **Select Customer & Price Tier:** In **Sales & Invoicing**, pick the customer, wholesale or retail pricing, and currency (\`${envelope.currency}\` / SAR / USD).\n2. **Stock & Credit-Limit Pre-Check:** Before posting, I verify multi-warehouse stock availability and the customer's credit limit.\n3. **Mandatory Confirmation Gate:** Every invoice or voucher draft opens a full preview card (**Posting Confirmation Gate**) — nothing is ever auto-committed without your explicit confirmation click.\n\nWant me to open **Sales** or **prefill an invoice draft** for preview?`;
    return {
      handled: true,
      subagent: "teacher_ai",
      replyAr,
      replyEn,
      followUpChips: buildContextGroundedChips({ ...envelope, activeScreen: "sales" }, envelope.dialect).followUpChips,
      actionChips: [
        {
          id: "t_open_sales",
          kind: "open_screen",
          labelAr: "فتح شاشة المبيعات",
          labelEn: "Open Sales",
          targetTab: "sales",
          targetRoute: "/sales",
        },
        ...(envelope.canDraftFinancials
          ? [
              {
                id: "t_prefill_inv",
                kind: "prefill_draft" as const,
                labelAr: "تجهيز مسودة فاتورة",
                labelEn: "Prefill invoice draft",
                promptAr: "جهّز مسودة فاتورة مبيعات نقدية جديدة للمعاينة في بوابة تأكيد القيود.",
                promptEn: "Prefill a new cash sales invoice draft for preview in the confirmation gate.",
                requiresConfirmation: true,
              },
            ]
          : []),
        {
          id: "t_next_ledger",
          kind: "next_step",
          labelAr: "الخطوة التالية: دفتر الأستاذ",
          labelEn: "Next step: General Ledger",
          promptAr: "علّمني الخطوة التالية: مراجعة القيد المرحّل في دفتر الأستاذ وسند القبض.",
          promptEn: "Teach me the next step: reviewing posted entries in the General Ledger and receipt vouchers.",
        },
      ],
      executionTrace: {
        intent: "teacher_invoicing_workflow",
        subagent: "teacher_ai",
        subagentLabelAr: TRADING_SUBAGENTS.teacher_ai.labelAr,
        subagentLabelEn: TRADING_SUBAGENTS.teacher_ai.labelEn,
        targetRouteOrModal: "tab:sales",
        parameters: { confirmationGate: true, currency: envelope.currency },
        safetyTier: "guided_walkthrough",
        identityScope: `${envelope.displayRoleEn} (${envelope.actorType})`,
        workspaceScope: `${envelope.workspaceLabel} · ${envelope.activeScreen}`,
      },
    };
  }

  // Webhooks, Custom Domain Link/Unlink & Strict Isolation walkthrough
  if (/(?:webhook|hmac|custom\s+domain|dns|unlink|isolation|ويب\s*هوك|نطاق\s+مخصص|فك\s+ربط|عزل)/i.test(message)) {
    const replyAr = `${openerAr}\n\n**دليل المعلم الذكي — الويب هوك والنطاق المخصص والعزل الصارم (${envelope.workspaceLabel}):**\n1. **الويب هوك (Webhooks):** من **إعدادات النظام ← إدارة نقاط الويب هوك** أضف رابط HTTPS عام (يتم حظر localhost والشبكات الخاصة تلقائياً لحماية SSRF)، واختر الأحداث واحفظ مفتاح التوقيع **HMAC-SHA256** (\`X-Platform-Signature\`)، ثم استخدم **اختبار** وإعادة المحاولة.\n2. **ربط وفك ربط النطاق المخصص:** أدخل نطاقك المخصص وأضف سجلات \`CNAME\` / \`A\` و \`TXT\` (\`_uas-verify\`) ثم اضغط **تحقق من DNS** ثم **تفعيل**، ويمكنك **فك الربط** بأمان مع حماية نطاقات المنصة الأساسية.\n3. **العزل الصارم والتدقيق:** جميع مفاتيح الويب هوك معزولة لمساحة عملك فقط (محجوبة بـ \`403 Forbidden\` عن المدير العام للمنصة) وتُوثّق في سجل التدقيق.\n\n*ملاحظة: لا يتم تعديل أي إعدادات تلقائياً من المحادثة.*`;
    const replyEn = `Here is your step-by-step **Teacher AI** guide for **Webhooks, Custom Domains & Isolation** in **${envelope.workspaceLabel}**:\n\n1. **Workspace Webhooks:** Open **System Admin → Workspace Webhooks Manager**, add a public HTTPS endpoint (localhost & private IPs are blocked for SSRF protection), copy your one-time **HMAC-SHA256** signing secret (\`X-Platform-Signature\`), and use **Test** / **Retry** with full delivery logs.\n2. **Custom Domain Link / Unlink:** Link your hostname, add the \`CNAME\` / \`A\` and \`_uas-verify\` \`TXT\` records, click **Verify DNS**, and track status (\`PENDING_DNS\` → \`VERIFIED\` / \`SSL_PENDING\`). Use **Unlink** with confirmation anytime (primary platform domains are protected).\n3. **Strict Isolation & Audit Trail:** Workspace webhooks and secrets are strictly scoped to your workspace (\`403 Forbidden\` on default/Super Admin scope), with every action recorded in Audit Logs.\n\n*Note: Guidance is read-only and never auto-commits mutations.*`;
    return {
      handled: true,
      subagent: "teacher_ai",
      replyAr,
      replyEn,
      followUpChips: buildContextGroundedChips(envelope, envelope.dialect).followUpChips,
      actionChips: [
        {
          id: "t_open_system",
          kind: "open_screen",
          labelAr: "فتح إعدادات النظام",
          labelEn: "Open System Settings",
          targetTab: "system",
          targetRoute: "/system",
        },
      ],
      executionTrace: {
        intent: "teacher_webhooks_domains_isolation",
        subagent: "teacher_ai",
        subagentLabelAr: TRADING_SUBAGENTS.teacher_ai.labelAr,
        subagentLabelEn: TRADING_SUBAGENTS.teacher_ai.labelEn,
        targetRouteOrModal: "tab:system",
        parameters: { webhooks: true, customDomains: true, isolation: true },
        safetyTier: "guided_walkthrough",
        identityScope: `${envelope.displayRoleEn} (${envelope.actorType})`,
        workspaceScope: `${envelope.workspaceLabel} · ${envelope.activeScreen}`,
      },
    };
  }

  // General Workspace / Platform Teacher Walkthrough
  const replyAr = `${openerAr}\n\n**خارطة المعلم الذكي في Trading-YE (${envelope.displayRoleAr} · ${envelope.workspaceLabel}):**\n1. **إدارة مساحة العمل (\`${envelope.workspaceLabel}\`):** اضبط الهوية والعملات (\`${envelope.currency}\`) وصلاحيات المستخدمين من شاشة **إعدادات مساحة العمل**.\n2. **المخزون والوسائط:** استورد الأصناف بوحدات الجملة والتجزئة وأضف معرض الصور وفيديو **5 ميجا / 15 ثانية HD**.\n3. **المبيعات وبوابة تأكيد القيود:** أنشئ الفواتير مع فحص الحد الائتماني والمخزون، واعتمد كل ترحيل عبر **بوابة تأكيد القيود**.\n4. **التقارير والخزينة:** تابع كشوف الحسابات والسيولة ودفتر الأستاذ لحظياً.\n\nأي خطوة تحب نطبقها معاً الآن؟`;
  const replyEn = `Welcome! Here is your role-tailored **Teacher AI** roadmap for **Trading-YE** (${envelope.displayRoleEn} · ${envelope.workspaceLabel}):\n\n1. **Workspace Setup (\`${envelope.workspaceLabel}\`):** Configure branding, currencies (\`${envelope.currency}\`), and team permissions under **Workspace Settings**.\n2. **Catalog, Multi-Units & Media:** Import SKUs across warehouses with wholesale/partial units, photo galleries, and **5 MB / 15s HD-first** videos.\n3. **Invoicing & Confirmation Gate:** Draft invoices with automatic credit-limit & stock checks — always confirmed through the **Posting Confirmation Gate**.\n4. **Treasury & Ledger:** Monitor cashboxes, receivables, and financial statements in real time.\n\nWhich step would you like to practice together first?`;

  return {
    handled: true,
    subagent: "teacher_ai",
    replyAr,
    replyEn,
    followUpChips: buildContextGroundedChips(envelope, envelope.dialect).followUpChips,
    actionChips: [
      ...(isWorkspace
        ? [
            {
              id: "t_open_sys",
              kind: "open_screen" as const,
              labelAr: "فتح إعدادات مساحة العمل",
              labelEn: "Open Workspace Settings",
              targetTab: "system" as TabId,
              targetRoute: "/system",
            },
          ]
        : [
            {
              id: "t_open_inv_gen",
              kind: "open_screen" as const,
              labelAr: "فتح المخزون والأصناف",
              labelEn: "Open Inventory",
              targetTab: "inventory" as TabId,
              targetRoute: "/inventory",
            },
          ]),
      ...(envelope.canDraftFinancials
        ? [
            {
              id: "t_prefill_gen",
              kind: "prefill_draft" as const,
              labelAr: "تجهيز مسودة فاتورة",
              labelEn: "Prefill invoice draft",
              promptAr: "جهّز لي مسودة فاتورة مبيعات للمعاينة عبر بوابة تأكيد القيود.",
              promptEn: "Prefill a sales invoice draft for preview via the confirmation gate.",
              requiresConfirmation: true,
            },
          ]
        : []),
      {
        id: "t_next_media_gen",
        kind: "next_step",
        labelAr: "الخطوة التالية: الصور وفيديو 15s",
        labelEn: "Next step: Gallery & 15s video",
        promptAr: "علّمني خطوة بخطوة إدارة معرض صور الصنف وفيديو 5 ميجا / 15 ثانية HD.",
        promptEn: "Teach me step by step how to manage multi-image galleries and 5 MB / 15s HD videos.",
      },
    ],
    executionTrace: {
      intent: isWorkspace ? "teacher_workspace_setup" : "teacher_platform_overview",
      subagent: "teacher_ai",
      subagentLabelAr: TRADING_SUBAGENTS.teacher_ai.labelAr,
      subagentLabelEn: TRADING_SUBAGENTS.teacher_ai.labelEn,
      targetRouteOrModal: isWorkspace ? "tab:system" : `tab:${envelope.activeScreen}`,
      parameters: { role: envelope.actorType, screen: envelope.activeScreen },
      safetyTier: "guided_walkthrough",
      identityScope: `${envelope.displayRoleEn} (${envelope.actorType})`,
      workspaceScope: `${envelope.workspaceLabel} · ${envelope.activeScreen}`,
    },
  };
}

export function isTeacherWalkthroughPrompt(message: string): boolean {
  return TEACHER_INTENT_RE.test(message || "");
}
