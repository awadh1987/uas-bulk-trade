export type TradingSectorMode = "HARVEST" | "COMMERCIAL";

/**
 * Returns true strictly when the active sector is agricultural ("HARVEST").
 */
export function isHarvestSector(sector?: string | null): boolean {
  return String(sector || "").trim().toUpperCase() === "HARVEST";
}

/**
 * SSR/CSR-safe default trading sector resolution.
 * Uses Next.js public env / APP_DOMAIN (identical on server and client) so initial React hydration matches.
 * Defaults to "COMMERCIAL" on trading-ye.online and any non-qat.world commercial domain.
 */
export function resolveDefaultTradingSector(): TradingSectorMode {
  const configuredUrl =
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.APP_DOMAIN ||
    "";
  if (/qat\.world/i.test(configuredUrl)) {
    return "HARVEST";
  }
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
 * Returns trading-first terminology by default ("COMMERCIAL"), scoping agricultural/harvest
 * terms ("قطفة", "علاقية", "مقطوف", "مرشة") strictly to "HARVEST".
 */
export function getSectorTerms(
  sector: TradingSectorMode = "COMMERCIAL",
  lang: "ar" | "en" = "ar"
): SectorTerminology {
  const harvest = isHarvestSector(sector);
  if (lang === "en") {
    return harvest
      ? {
          cycleLabel: "Harvest / Spray",
          cycleShort: "Harvest",
          allCycles: "All Harvests",
          projectCycleCol: "Project / Harvest",
          customCycleOption: "Custom Harvest / Spray",
          customCyclePlaceholder: "Enter custom harvest or spray cycle...",
          defaultCycleName: "First Harvest",
          gradeLabel: "Crop Grade",
          unitSingular: "bundle",
          unitPlural: "bundles",
          inboundQtyLabel: "Harvested Bundles",
          inboundColShort: "Harvested",
          lockPeriodToast: "🔒 Harvest period locked cleanly",
          unlockPeriodToast: "🔓 Harvest period reopened for editing",
        }
      : {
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

  return harvest
    ? {
        cycleLabel: "القطفة / المرشة",
        cycleShort: "القطفة",
        allCycles: "كل القطفات/المرشات",
        projectCycleCol: "المشروع / القطفة",
        customCycleOption: "قطفة / مرشة مخصصة",
        customCyclePlaceholder: "أدخل اسم القطفة أو المرشة المخصصة...",
        defaultCycleName: "القطفة الأولى",
        gradeLabel: "نوع المحصول / الدرجة",
        unitSingular: "علاقية",
        unitPlural: "علاقيات",
        inboundQtyLabel: "العلاقيات المقطوفة",
        inboundColShort: "المقطوف",
        lockPeriodToast: "🔒 تم إغلاق القطفة محاسبياً ومنع التعديل المباشر",
        unlockPeriodToast: "🔓 تم فتح القطفة للتعديل",
      }
    : {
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

export function resolveDefaultUnitForSector(sector?: string | null): {
  code: string;
  labelAr: string;
  labelEn: string;
} {
  if (isHarvestSector(sector)) {
    return {
      code: "QAT_BUNCH",
      labelAr: "علاقية",
      labelEn: "Harvest Bunch",
    };
  }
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
 * Client-safe filter that excludes agricultural QAT_BUNCH ("علاقية قات") units
 * when COMMERCIAL sector is active, and prioritizes QAT_BUNCH in HARVEST sector.
 */
export function getSectorUnitOptions<T extends SectorUnitOptionLike>(
  unitOptions: T[],
  sector: TradingSectorMode = "COMMERCIAL"
): T[] {
  const list = Array.isArray(unitOptions) ? unitOptions : [];
  if (sector === "HARVEST") {
    const qatUnits = list.filter((u) => isQatUnitOption(u));
    const headQat =
      qatUnits.length > 0
        ? qatUnits
        : [resolveDefaultUnitForSector("HARVEST") as T];
    const headCodes = new Set(headQat.map((u) => String(u.code || "").toUpperCase()));
    const restNonOther = list.filter(
      (u) => !headCodes.has(String(u.code || "").toUpperCase()) && String(u.code || "").toUpperCase() !== "OTHER"
    );
    const otherOpt =
      list.find((u) => String(u.code || "").toUpperCase() === "OTHER") ||
      ({ code: "OTHER", labelAr: "أخرى", labelEn: "Other" } as T);
    return [...headQat, ...restNonOther, otherOpt];
  }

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
