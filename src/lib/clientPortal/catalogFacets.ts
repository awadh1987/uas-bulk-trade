/**
 * Shared Commercial Category Templates & Facet Helpers (Client + Server Safe)
 * --------------------------------------------------------------------------
 * Maps tenant-published catalog categories into the 7 canonical commercial activity
 * templates so large catalogs (2,992–50,000+ items) split cleanly into lightweight
 * server-paginated category tabs & sub-pages without overwhelming mobile WebViews.
 */

export interface PortalCategoryTemplateSpec {
  templateKey: string;
  nameAr: string;
  nameEn: string;
  shortAr: string;
}

export interface CatalogCategoryFacet {
  category: string;
  templateKey: string;
  count: number;
}

export interface CatalogTemplateFacet {
  templateKey: string;
  nameAr: string;
  nameEn: string;
  shortAr: string;
  count: number;
}

export interface CatalogPaginationMeta {
  page: number;
  limit: number;
  totalCount: number;
  filteredTotalCount: number;
  totalPages: number;
  hasMore: boolean;
  nextCursor: string | null;
}

export const PORTAL_CATEGORY_TEMPLATES: readonly PortalCategoryTemplateSpec[] = [
  {
    templateKey: "FOOD_GROCERY",
    nameAr: "المواد الغذائية والتموين",
    nameEn: "Food & Groceries",
    shortAr: "غذائية وتموين",
  },
  {
    templateKey: "GRAINS_OILS",
    nameAr: "الحبوب والدقيق والزيوت",
    nameEn: "Grains, Flour & Oils",
    shortAr: "حبوب وزيوت",
  },
  {
    templateKey: "BEVERAGES",
    nameAr: "المشروبات والعصائر والمياه",
    nameEn: "Beverages, Juices & Water",
    shortAr: "مشروبات وعصائر",
  },
  {
    templateKey: "CLEANING_HOUSEHOLD",
    nameAr: "المنظفات والمستلزمات المنزلية",
    nameEn: "Cleaning & Household",
    shortAr: "منظفات ومنزلية",
  },
  {
    templateKey: "PACKAGING",
    nameAr: "مواد التعبئة والتغليف",
    nameEn: "Packaging & Wrapping",
    shortAr: "تعبئة وتغليف",
  },
  {
    templateKey: "HARDWARE",
    nameAr: "الأدوات ومواد البناء والكهرباء",
    nameEn: "Hardware, Building & Electrical",
    shortAr: "بناء وكهرباء",
  },
  {
    templateKey: "BLANK_CUSTOM",
    nameAr: "نشاط تجاري مخصص (قالب مرن)",
    nameEn: "Custom Commercial Items",
    shortAr: "أصناف عامة ومخصصة",
  },
] as const;

const VALID_TEMPLATE_KEYS = new Set(PORTAL_CATEGORY_TEMPLATES.map((t) => t.templateKey));

export function normalizeTemplateKey(raw?: string | null): string | null {
  const clean = String(raw || "").trim().toUpperCase();
  if (!clean || clean === "ALL") return null;
  if (VALID_TEMPLATE_KEYS.has(clean)) return clean;
  return null;
}

/**
 * Deterministically maps any Arabic/English category label or categoryGroup into one of the
 * 7 canonical commercial activity templates.
 */
export function resolveTemplateKeyForCategory(
  categoryLabel?: string | null,
  categoryGroup?: string | null
): string {
  const groupUpper = String(categoryGroup || "").trim().toUpperCase();
  if (VALID_TEMPLATE_KEYS.has(groupUpper)) return groupUpper;

  const text = `${String(categoryLabel || "")} ${String(categoryGroup || "")}`.toLowerCase();

  if (
    /(مشروب|عصير|عصائر|مياه|ماء|قهوة|شاي|غازي|طاقة|beverage|drink|juice|water|soda|coffee|tea)/.test(
      text
    )
  ) {
    return "BEVERAGES";
  }
  if (
    /(حبوب|دقيق|طحين|زيت|زيوت|سمن|أرز|ارز|سكر|بقول|مكرونة|grain|flour|oil|rice|sugar|ghee)/.test(
      text
    )
  ) {
    return "GRAINS_OILS";
  }
  if (
    /(منظف|صابون|شامبو|غسيل|مطهر|عناية|منزلية|ورقيات|مناديل|حفاض|clean|detergent|soap|household|tissue|paper|hygiene)/.test(
      text
    )
  ) {
    return "CLEANING_HOUSEHOLD";
  }
  if (
    /(تعبئة|تغليف|أكياس|اكياس|علب بلاستيك|علب سفري|علب فارغة|علب كرتون|بلاستيك|فوم|كراتين فارغة|سفري|packag|wrap|bag|foil|disposable)/.test(
      text
    )
  ) {
    return "PACKAGING";
  }
  if (
    /(بناء|كهرباء|أدوات|ادوات|حدادة|سباكة|طلاء|دهان|معدات|بطارية|لمب|سلك|hardware|build|electric|tool|plumb|paint)/.test(
      text
    )
  ) {
    return "HARDWARE";
  }
  if (
    /(غذائ|تموين|معلب|بسكويت|حلوي|شوكولات|ألبان|البان|أجبان|اجبان|حليب|بيض|مربى|مرباء|عسل|توابل|بهار|صلصة|لحم|تونة|جبن|سناك|شيبس|food|grocer|biscuit|candy|chocolate|dairy|milk|cheese|canned|snack)/.test(
      text
    )
  ) {
    return "FOOD_GROCERY";
  }

  return "BLANK_CUSTOM";
}

export function buildTemplateFacetsFromCategories(
  categoryFacets: CatalogCategoryFacet[]
): CatalogTemplateFacet[] {
  const counts = new Map<string, number>();
  for (const cf of categoryFacets) {
    const key = VALID_TEMPLATE_KEYS.has(cf.templateKey) ? cf.templateKey : "BLANK_CUSTOM";
    counts.set(key, (counts.get(key) || 0) + cf.count);
  }
  return PORTAL_CATEGORY_TEMPLATES.map((tpl) => ({
    templateKey: tpl.templateKey,
    nameAr: tpl.nameAr,
    nameEn: tpl.nameEn,
    shortAr: tpl.shortAr,
    count: counts.get(tpl.templateKey) || 0,
  }));
}
