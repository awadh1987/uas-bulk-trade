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
    const qatUnits = list.filter(
      (u) => u.code === "QAT_BUNCH" || u.labelAr.includes("علاقية قات")
    );
    const rest = list.filter(
      (u) => !(u.code === "QAT_BUNCH" || u.labelAr.includes("علاقية قات"))
    );
    return [...qatUnits, ...rest];
  }
  const commercialList = list.filter(
    (u) => !(u.code === "QAT_BUNCH" || u.labelAr.includes("علاقية") || u.labelAr.includes("قات"))
  );
  if (commercialList.length > 0) {
    return commercialList;
  }
  return [
    { code: "CARTON", labelAr: "كرتون", labelEn: "Carton" } as T,
    { code: "BAG", labelAr: "كيس", labelEn: "Bag" } as T,
    { code: "PIECE", labelAr: "حبة", labelEn: "Piece" } as T,
    { code: "KG", labelAr: "كجم", labelEn: "Kg" } as T,
    { code: "OTHER", labelAr: "أخرى", labelEn: "Other" } as T,
  ];
}
