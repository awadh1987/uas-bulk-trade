export type TradingSectorMode = "HARVEST" | "COMMERCIAL";

/**
 * Returns false on trading-ye: strictly commercial trading sector.
 */
export function isHarvestSector(_sector?: string | null): boolean {
  void _sector;
  return false;
}

/**
 * SSR/CSR-safe default trading sector resolution.
 * Strictly returns "COMMERCIAL" for trading-ye.
 */
export function resolveDefaultTradingSector(): TradingSectorMode {
  return "COMMERCIAL";
}

export interface SectorTerminology {
  cycleLabel: string;
  cycleShort: string;
  allCycles: string;
  projectCycleCol: string;
  customCycleOption: string;
  customCyclePlaceholder: string;
  defaultCycleName: string;
  gradeLabel: string;
  unitSingular: string;
  unitPlural: string;
  inboundQtyLabel: string;
  inboundColShort: string;
  lockPeriodToast: string;
  unlockPeriodToast: string;
}

/**
 * Returns trading-first terminology ("COMMERCIAL") across all modules.
 */
export function getSectorTerms(
  _sector: TradingSectorMode = "COMMERCIAL",
  lang: "ar" | "en" = "ar"
): SectorTerminology {
  void _sector;
  if (lang === "en") {
    return {
      cycleLabel: "Batch / Period",
      cycleShort: "Batch",
      allCycles: "All Batches / Periods",
      projectCycleCol: "Project / Batch",
      customCycleOption: "Custom Batch / Period",
      customCyclePlaceholder: "Enter operational batch or period name...",
      defaultCycleName: "Supply Batch 1",
      gradeLabel: "Item / Category",
      unitSingular: "unit",
      unitPlural: "units",
      inboundQtyLabel: "Inbound Qty",
      inboundColShort: "Inbound",
      lockPeriodToast: "🔒 Accounting period locked cleanly",
      unlockPeriodToast: "🔓 Accounting period reopened for editing",
    };
  }

  return {
    cycleLabel: "الدفعة / الفترة",
    cycleShort: "الدفعة",
    allCycles: "كافة الدفعات / الفترات",
    projectCycleCol: "المشروع / الدفعة",
    customCycleOption: "دفعة / فترة مخصصة",
    customCyclePlaceholder: "أدخل اسم أو رقم الدفعة التشغيلية...",
    defaultCycleName: "دفعة توريد 1",
    gradeLabel: "الصنف / الفئة",
    unitSingular: "وحدة",
    unitPlural: "وحدات",
    inboundQtyLabel: "الكمية الواردة",
    inboundColShort: "الوارد",
    lockPeriodToast: "🔒 تم إغلاق الفترة المحاسبية ومنع التعديل المباشر",
    unlockPeriodToast: "🔓 تم فتح الفترة المحاسبية للتعديل",
  };
}

export interface SectorUnitOptionLike {
  code: string;
  labelAr: string;
  labelEn?: string;
  defaultUnitPrice?: number;
}

export const COMMERCIAL_DEFAULT_UNIT_OPTIONS: SectorUnitOptionLike[] = [
  { code: "CARTON", labelAr: "كرتون", labelEn: "Carton" },
  { code: "BUNDLE", labelAr: "ربطة", labelEn: "Bundle" },
  { code: "BAG", labelAr: "كيس", labelEn: "Bag" },
  { code: "PIECE", labelAr: "حبة", labelEn: "Piece" },
  { code: "KG", labelAr: "كجم", labelEn: "Kg" },
  { code: "LITER", labelAr: "لتر", labelEn: "Liter" },
  { code: "OTHER", labelAr: "أخرى", labelEn: "Other" },
];

export function resolveDefaultUnitForSector(_sector?: string | null): {
  code: string;
  labelAr: string;
  labelEn: string;
} {
  void _sector;
  return { code: "CARTON", labelAr: "كرتون", labelEn: "Carton" };
}

function isQatUnitOption(u: SectorUnitOptionLike): boolean {
  const code = String(u.code || "").trim().toUpperCase();
  const labelAr = String(u.labelAr || "");
  const labelEn = String(u.labelEn || "");
  return (
    code === "QAT_BUNCH" ||
    /(علاقية|علاقيات|قات)/.test(labelAr) ||
    /\bqat\b/i.test(labelEn)
  );
}

/**
 * Client-safe filter that excludes agricultural QAT_BUNCH units and returns commercial units.
 */
export function getSectorUnitOptions<T extends SectorUnitOptionLike>(
  unitOptions: T[],
  _sector: TradingSectorMode = "COMMERCIAL"
): T[] {
  void _sector;
  const list = Array.isArray(unitOptions) ? unitOptions : [];
  const nonQatList = list.filter((u) => !isQatUnitOption(u));
  const byCode = new Map<string, T>();
  for (const item of nonQatList) {
    const code = String(item.code || "").trim().toUpperCase();
    if (code && !byCode.has(code)) {
      byCode.set(code, { ...item, code } as T);
    }
  }

  const orderedCodes = ["CARTON", "BUNDLE", "BAG", "PIECE", "KG", "LITER"];
  const result: T[] = [];
  const used = new Set<string>();

  for (const code of orderedCodes) {
    const canonical = COMMERCIAL_DEFAULT_UNIT_OPTIONS.find((d) => d.code === code)!;
    const existing = byCode.get(code);
    result.push(
      existing
        ? existing
        : ({ code: canonical.code, labelAr: canonical.labelAr, labelEn: canonical.labelEn } as T)
    );
    used.add(code);
  }

  for (const item of nonQatList) {
    const code = String(item.code || "").trim().toUpperCase();
    if (!code || used.has(code) || code === "OTHER") continue;
    result.push(item);
    used.add(code);
  }

  const existingOther = byCode.get("OTHER");
  result.push(
    existingOther || ({ code: "OTHER", labelAr: "أخرى", labelEn: "Other" } as T)
  );
  return result;
}
