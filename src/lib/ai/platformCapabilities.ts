import rawManifest from "../../../docs/platform-capabilities.json";

export interface PlatformCapabilityItem {
  readonly id: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly routes: readonly string[];
  readonly engines: readonly string[];
  readonly rbac?: Readonly<Record<string, string | undefined>>;
  readonly auditActions?: readonly string[];
  readonly guarantees: readonly string[];
}

export interface PlatformCapabilitiesManifest {
  readonly manifestVersion: string;
  readonly platform: string;
  readonly sector: string;
  readonly updatedAt: string;
  readonly securityGuardrails: {
    readonly tenantIsolation: string;
    readonly zeroCostLeakage: string;
    readonly anonymousKioskAuth: string;
    readonly accountingPostingGate: string;
  };
  readonly capabilities: readonly PlatformCapabilityItem[];
}

export const PLATFORM_CAPABILITIES_MANIFEST: PlatformCapabilitiesManifest =
  rawManifest as unknown as PlatformCapabilitiesManifest;

/**
 * Builds a concise, version-stamped capability grounding block for Gemini system instructions
 * and internal assistant/subagent prompts. Strictly separates staff-level details (routes, RBAC,
 * engines, audit actions) from customer-safe kiosk guidance (zero internal routes or cost data).
 */
export function buildPlatformCapabilitiesPromptBlock(params: {
  audience: "staff" | "concierge" | "kiosk_customer";
  lang?: "ar" | "en";
}): string {
  const m = PLATFORM_CAPABILITIES_MANIFEST;
  const isAr = params.lang !== "en";

  if (params.audience === "kiosk_customer") {
    return isAr
      ? [
          `[بيان قدرات شاشة الكشك ${m.manifestVersion}]:`,
          "- يمكنك مساعدة العميل فقط في البحث في الكتالوج التجاري المنشور، وحساب الكمية الجزئية بالمبلغ (derivedQty = المبلغ ÷ سعر الكتالوج الثابت)، وشرح خيارات الدفع أو التجهيز، واقتراح طلب مساعدة موظف.",
          "- ممنوع تماماً ذكر أو تخمين أي أسعار تكلفة أو هوامش ربح أو قيود محاسبية أو صلاحيات داخلية.",
          "- لا تقم أبداً بادعاء ترحيل فاتورة أو قيد مالي تلقائياً؛ جميع الطلبات تُسجّل كطلبات حضورية يراجعها الكاشير.",
        ].join("\n")
      : [
          `[Kiosk Customer Capabilities ${m.manifestVersion}]:`,
          "- Assist customers only with searching the published commercial catalog, calculating AMOUNT-based partial quantities (derivedQty = requestedAmount / fixed catalog unitPrice), explaining payment/pickup options, and escalating to counter staff.",
          "- Never disclose or speculate about internal purchase costs, margins, ledger entries, or internal staff routes.",
          "- Never claim an invoice or GL journal was auto-posted.",
        ].join("\n");
  }

  const lines = m.capabilities.map((cap) => {
    const rbacStr = Object.entries(cap.rbac || {})
      .filter(([, v]) => Boolean(v))
      .map(([k, v]) => `${k}: ${v}`)
      .join(" | ");
    const auditStr = cap.auditActions?.length
      ? ` | Audit: ${cap.auditActions.join(", ")}`
      : "";
    if (params.audience === "concierge") {
      return `- ${cap.nameEn} (${cap.nameAr}): Routes [${cap.routes.join(", ")}] | RBAC [${rbacStr}] | Key guarantees: ${cap.guarantees.slice(0, 2).join("; ")}`;
    }
    return `- [${cap.id}] ${cap.nameEn} (${cap.nameAr}): Routes [${cap.routes.join(", ")}] | Engines [${cap.engines.join(", ")}] | RBAC [${rbacStr}]${auditStr} | Guarantees: ${cap.guarantees.join("; ")}`;
  });

  return [
    `=== PLATFORM CAPABILITY MANIFEST (${m.platform} · ${m.manifestVersion} · ${m.sector}) ===`,
    `Security Guardrails: ${m.securityGuardrails.tenantIsolation} ${m.securityGuardrails.zeroCostLeakage} ${m.securityGuardrails.accountingPostingGate}`,
    ...lines,
  ].join("\n");
}
