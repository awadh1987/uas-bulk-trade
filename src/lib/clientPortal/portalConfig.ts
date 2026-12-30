import { prisma } from "@/lib/prisma";
import { normalizeSectorMode, type SectorMode } from "@/lib/clientPortal/portalPolicy";
import {
  COMMERCIAL_DEFAULT_UNIT_OPTIONS,
  getSectorUnitOptions,
  resolveDefaultTradingSector,
  resolveDefaultUnitForSector,
  type TradingSectorMode,
} from "../sectorTerminology";
export {
  COMMERCIAL_DEFAULT_UNIT_OPTIONS,
  getSectorUnitOptions,
  resolveDefaultUnitForSector,
};

export interface PickupOptionConfig {
  code: string;
  labelAr: string;
  labelEn?: string;
  type: "MARKET" | "BRANCH" | "WAREHOUSE" | "OTHER";
}

export interface PortalUnitOption {
  code: string;
  labelAr: string;
  labelEn?: string;
  defaultUnitPrice?: number;
}

export interface PortalClientTypeOption {
  code: string;
  labelAr: string;
  labelEn?: string;
}

export interface PortalCustomFieldDef {
  key: string;
  labelAr: string;
  required?: boolean;
  type?: "text" | "number" | "select";
  options?: string[];
  placeholder?: string;
}

export interface SectorFormSectionConfig {
  headingAr: string;
  subtitleAr: string;
  allowUnlistedItems: boolean;
  customFields: PortalCustomFieldDef[];
}

export interface TenantFormConfig {
  portalEnabled: boolean;
  approvalPolicy: "MANUAL" | "AUTO";
  requestHeadingAr: string;
  requestSubtitleAr: string;
  allowCustomPickup: boolean;
  allowUnlistedItems: boolean;
  defaultReserveStock: boolean;
  /** Opt-in hard-block on portal order submit when customer exceeds creditLimit (default false = advisory warning). */
  blockPortalOrdersOnCreditLimit: boolean;
  /** Opt-in hard-block on portal order submit when customer has overdue unpaid invoices (default false = advisory warning). */
  blockPortalOrdersOnOverdueInvoices: boolean;
  /** Tenant default sector visibility for clients (BOTH | HARVEST_ONLY | COMMERCIAL_ONLY). */
  defaultSectorMode: SectorMode;
  /** Let clients pick their preferred sector during self-registration. */
  allowSectorPreferenceOnRegister: boolean;
  pickupOptions: PickupOptionConfig[];
  unitOptions: PortalUnitOption[];
  clientTypes: PortalClientTypeOption[];
  customRegistrationFields: PortalCustomFieldDef[];
  customRequestFields: PortalCustomFieldDef[];
  sectorForms?: {
    HARVEST: SectorFormSectionConfig;
    COMMERCIAL: SectorFormSectionConfig;
  };
}

export const PORTAL_FORM_SETTING_ID = "portal_form";

export const DEFAULT_SECTOR_FORMS: {
  HARVEST: SectorFormSectionConfig;
  COMMERCIAL: SectorFormSectionConfig;
} = {
  HARVEST: {
    headingAr: "تسجيل طلب — القطاع التجاري",
    subtitleAr: "طلب البضائع التجارية وأصناف الجملة والتجزئة مع تحديد موقع الاستلام المباشر",
    allowUnlistedItems: true,
    customFields: [],
  },
  COMMERCIAL: {
    headingAr: "طلب شراء — القطاع التجاري",
    subtitleAr: "تقديم طلب شراء بضائع الجملة والتجزئة والمواد الغذائية وغير الغذائية والوقود",
    allowUnlistedItems: true,
    customFields: [],
  },
};

export const DEFAULT_TENANT_FORM_CONFIG: TenantFormConfig = {
  portalEnabled: true,
  approvalPolicy: "MANUAL",
  requestHeadingAr: "تسجيل طلب",
  requestSubtitleAr: "تقديم طلب شراء بضاعة ومتابعة حالتها الفورية وكشف حسابك المالي",
  allowCustomPickup: true,
  allowUnlistedItems: true,
  defaultReserveStock: false,
  blockPortalOrdersOnCreditLimit: false,
  blockPortalOrdersOnOverdueInvoices: false,
  defaultSectorMode: "COMMERCIAL_ONLY",
  allowSectorPreferenceOnRegister: false,
  pickupOptions: [
    { code: "MARKET", labelAr: "السوق", labelEn: "Market", type: "MARKET" },
    { code: "BRANCH_MAIN", labelAr: "فرع المبيعات الرئيسي", labelEn: "Main Branch", type: "BRANCH" },
    { code: "WH_MAIN", labelAr: "مخزن رقم 1", labelEn: "Warehouse #1", type: "WAREHOUSE" },
    { code: "OTHER", labelAr: "أخرى", labelEn: "Other", type: "OTHER" },
  ],
  unitOptions: COMMERCIAL_DEFAULT_UNIT_OPTIONS.map((u) => ({ ...u })),
  clientTypes: [
    { code: "BULK_WHOLESALE", labelAr: "جملة كبرى (BULK)", labelEn: "Bulk Wholesale" },
    { code: "PARTIAL_RETAIL", labelAr: "تجزئة / قطاعي (PARTIAL)", labelEn: "Partial Retail" },
    { code: "VIP_DISTRIBUTOR", labelAr: "موزع معتمد VIP", labelEn: "VIP Distributor" },
    { code: "WHOLESALE", labelAr: "تاجر جملة", labelEn: "Wholesale" },
    { code: "RETAIL", labelAr: "محل تجزئة", labelEn: "Retail" },
    { code: "DISTRIBUTOR", labelAr: "موزع", labelEn: "Distributor" },
    { code: "DIRECT_CLIENT", labelAr: "عميل مباشر", labelEn: "Direct Client" },
    { code: "OTHER", labelAr: "أخرى", labelEn: "Other" },
  ],
  customRegistrationFields: [],
  customRequestFields: [],
  sectorForms: {
    HARVEST: { ...DEFAULT_SECTOR_FORMS.HARVEST },
    COMMERCIAL: { ...DEFAULT_SECTOR_FORMS.COMMERCIAL },
  },
};

function sanitizePickupOptions(input: unknown): PickupOptionConfig[] {
  if (!Array.isArray(input) || input.length === 0) {
    return [...DEFAULT_TENANT_FORM_CONFIG.pickupOptions];
  }
  const clean: PickupOptionConfig[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const obj = raw as Record<string, unknown>;
    const code = String(obj.code || "").trim().toUpperCase() || `LOC_${clean.length + 1}`;
    const labelAr = String(obj.labelAr || "").trim();
    if (!labelAr) continue;
    const rawType = String(obj.type || "BRANCH").toUpperCase();
    const type =
      rawType === "MARKET" || rawType === "BRANCH" || rawType === "WAREHOUSE" || rawType === "OTHER"
        ? rawType
        : "BRANCH";
    clean.push({ code, labelAr, labelEn: obj.labelEn ? String(obj.labelEn).trim() : undefined, type });
  }
  if (!clean.some((o) => o.code === "OTHER" || o.type === "OTHER")) {
    clean.push({ code: "OTHER", labelAr: "أخرى", labelEn: "Other", type: "OTHER" });
  }
  return clean.length > 0 ? clean : [...DEFAULT_TENANT_FORM_CONFIG.pickupOptions];
}

function sanitizeUnitOptions(input: unknown): PortalUnitOption[] {
  if (!Array.isArray(input) || input.length === 0) {
    return [...DEFAULT_TENANT_FORM_CONFIG.unitOptions];
  }
  const clean: PortalUnitOption[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const obj = raw as Record<string, unknown>;
    const code = String(obj.code || "").trim().toUpperCase() || `UNIT_${clean.length + 1}`;
    const labelAr = String(obj.labelAr || "").trim();
    if (!labelAr) continue;
    const rawPrice = Number(obj.defaultUnitPrice);
    const defaultUnitPrice =
      Number.isFinite(rawPrice) && rawPrice > 0 ? Math.round(rawPrice * 10000) / 10000 : undefined;
    clean.push({
      code,
      labelAr,
      labelEn: obj.labelEn ? String(obj.labelEn).trim() : undefined,
      ...(defaultUnitPrice !== undefined ? { defaultUnitPrice } : {}),
    });
  }
  if (!clean.some((u) => u.code === "OTHER")) {
    clean.push({ code: "OTHER", labelAr: "أخرى", labelEn: "Other" });
  } else {
    const otherIdx = clean.findIndex((u) => u.code === "OTHER");
    if (otherIdx >= 0 && otherIdx < clean.length - 1) {
      const [otherOpt] = clean.splice(otherIdx, 1);
      clean.push(otherOpt);
    }
  }
  return clean;
}

function sanitizeCustomFields(input: unknown): PortalCustomFieldDef[] {
  if (!Array.isArray(input)) return [];
  const res: PortalCustomFieldDef[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const obj = raw as Record<string, unknown>;
    const labelAr = String(obj.labelAr || "").trim();
    if (!labelAr) continue;
    const key =
      String(obj.key || "")
        .trim()
        .replace(/[^a-zA-Z0-9_]/g, "_") || `field_${res.length + 1}`;
    const typeRaw = String(obj.type || "text").toLowerCase();
    const type = typeRaw === "number" || typeRaw === "select" ? typeRaw : "text";
    const options = Array.isArray(obj.options)
      ? obj.options.map((x) => String(x).trim()).filter(Boolean)
      : undefined;
    res.push({
      key,
      labelAr,
      required: Boolean(obj.required),
      type,
      options,
      placeholder: obj.placeholder ? String(obj.placeholder).trim() : undefined,
    });
  }
  return res;
}

export function normalizeTenantFormConfig(raw: unknown): TenantFormConfig {
  if (!raw || typeof raw !== "object") {
    return {
      ...DEFAULT_TENANT_FORM_CONFIG,
      sectorForms: {
        HARVEST: { ...DEFAULT_SECTOR_FORMS.HARVEST },
        COMMERCIAL: { ...DEFAULT_SECTOR_FORMS.COMMERCIAL },
      },
    };
  }
  const obj = raw as Record<string, unknown>;
  const policyRaw = String(obj.approvalPolicy || "MANUAL").toUpperCase();
  const rawSectors =
    obj.sectorForms && typeof obj.sectorForms === "object"
      ? (obj.sectorForms as Record<string, Record<string, unknown>>)
      : {};
  const normalizeSector = (key: "HARVEST" | "COMMERCIAL"): SectorFormSectionConfig => {
    const def = DEFAULT_SECTOR_FORMS[key];
    const src = rawSectors[key] || {};
    const rawSubtitle = String(src.subtitleAr || "").trim();
    const cleanSubtitle =
      key === "HARVEST" && rawSubtitle.includes("علاقيات القات")
        ? def.subtitleAr
        : rawSubtitle || def.subtitleAr;
    return {
      headingAr: String(src.headingAr || "").trim() || def.headingAr,
      subtitleAr: cleanSubtitle,
      allowUnlistedItems:
        src.allowUnlistedItems === undefined ? def.allowUnlistedItems : Boolean(src.allowUnlistedItems),
      customFields: sanitizeCustomFields(src.customFields),
    };
  };
  return {
    portalEnabled: obj.portalEnabled === undefined ? true : Boolean(obj.portalEnabled),
    approvalPolicy: policyRaw === "AUTO" ? "AUTO" : "MANUAL",
    requestHeadingAr:
      String(obj.requestHeadingAr || "").trim() || DEFAULT_TENANT_FORM_CONFIG.requestHeadingAr,
    requestSubtitleAr:
      String(obj.requestSubtitleAr || "").trim() || DEFAULT_TENANT_FORM_CONFIG.requestSubtitleAr,
    allowCustomPickup: obj.allowCustomPickup === undefined ? true : Boolean(obj.allowCustomPickup),
    allowUnlistedItems: obj.allowUnlistedItems === undefined ? true : Boolean(obj.allowUnlistedItems),
    defaultReserveStock: Boolean(obj.defaultReserveStock),
    blockPortalOrdersOnCreditLimit: Boolean(obj.blockPortalOrdersOnCreditLimit),
    blockPortalOrdersOnOverdueInvoices: Boolean(obj.blockPortalOrdersOnOverdueInvoices),
    defaultSectorMode: normalizeSectorMode(obj.defaultSectorMode, "BOTH"),
    allowSectorPreferenceOnRegister: Boolean(obj.allowSectorPreferenceOnRegister),
    pickupOptions: sanitizePickupOptions(obj.pickupOptions),
    unitOptions: sanitizeUnitOptions(obj.unitOptions),
    clientTypes:
      Array.isArray(obj.clientTypes) && obj.clientTypes.length > 0
        ? (obj.clientTypes as PortalClientTypeOption[]).filter((c) => c?.code && c?.labelAr)
        : [...DEFAULT_TENANT_FORM_CONFIG.clientTypes],
    customRegistrationFields: sanitizeCustomFields(obj.customRegistrationFields),
    customRequestFields: sanitizeCustomFields(obj.customRequestFields),
    sectorForms: {
      HARVEST: normalizeSector("HARVEST"),
      COMMERCIAL: normalizeSector("COMMERCIAL"),
    },
  };
}

export async function getTenantFormConfig(opts?: {
  sector?: TradingSectorMode;
}): Promise<TenantFormConfig> {
  const effectiveSector = opts?.sector ?? resolveDefaultTradingSector();
  try {
    const row = await prisma.tenantIntegrationSetting.findUnique({
      where: { id: PORTAL_FORM_SETTING_ID },
    });
    const normalized = row?.configJson
      ? normalizeTenantFormConfig(JSON.parse(row.configJson) as unknown)
      : normalizeTenantFormConfig(null);
    return {
      ...normalized,
      unitOptions: getSectorUnitOptions(normalized.unitOptions, effectiveSector),
    };
  } catch {
    const fallback = normalizeTenantFormConfig(null);
    return {
      ...fallback,
      unitOptions: getSectorUnitOptions(fallback.unitOptions, effectiveSector),
    };
  }
}

export async function saveTenantFormConfig(
  patch: Partial<TenantFormConfig>,
  updatedById?: string | null
): Promise<TenantFormConfig> {
  const current = await getTenantFormConfig();
  const merged = normalizeTenantFormConfig({
    ...current,
    ...patch,
  });

  await prisma.tenantIntegrationSetting.upsert({
    where: { id: PORTAL_FORM_SETTING_ID },
    update: {
      provider: "PORTAL_FORM_CONFIG",
      configJson: JSON.stringify(merged),
      isActive: merged.portalEnabled,
      updatedById: updatedById ?? null,
    },
    create: {
      id: PORTAL_FORM_SETTING_ID,
      provider: "PORTAL_FORM_CONFIG",
      configJson: JSON.stringify(merged),
      isActive: merged.portalEnabled,
      updatedById: updatedById ?? null,
    },
  });

  return merged;
}
