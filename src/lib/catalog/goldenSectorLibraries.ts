import * as XLSX from "xlsx";
import type { Prisma } from "@prisma/client";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import {
  COMMERCIAL_SECTOR_PRESETS,
  resolveOrCreateCustomCategoryTx,
  resolveOrCreateCustomUomTx,
} from "@/lib/catalog/intensiveCatalogEngine";

export interface GoldenSectorUnitTemplate {
  unitCode: string;
  unitNameAr: string;
  unitNameEn: string;
  multiplierToBase: number;
  allowBulk: boolean;
  allowPartial: boolean;
  bulkUnitPrice: number;
  partialUnitPrice: number;
}

export interface GoldenSectorSkuTemplate {
  sku: string;
  nameAr: string;
  nameEn: string;
  categoryAr: string;
  categoryEn: string;
  baseUnitCode: string;
  baseUnitAr: string;
  baseUnitEn: string;
  wholesalePrice: number;
  retailPrice: number;
  minSellPrice: number;
  /** Editable starter placeholder — always 0 so tenant enters real landed cost. */
  costPrice: number;
  conversions: GoldenSectorUnitTemplate[];
}

function mkSku(
  sku: string,
  nameAr: string,
  nameEn: string,
  categoryAr: string,
  categoryEn: string,
  baseUnitCode: string,
  baseUnitAr: string,
  baseUnitEn: string,
  packCode: string,
  packAr: string,
  packEn: string,
  mult: number,
  wholesaleBase: number,
  retailBase: number
): GoldenSectorSkuTemplate {
  const minSell = Math.round(wholesaleBase * 0.95);
  return {
    sku,
    nameAr,
    nameEn,
    categoryAr,
    categoryEn,
    baseUnitCode,
    baseUnitAr,
    baseUnitEn,
    wholesalePrice: wholesaleBase,
    retailPrice: retailBase,
    minSellPrice: minSell,
    costPrice: 0,
    conversions: [
      {
        unitCode: packCode,
        unitNameAr: `${packAr} ${mult}`,
        unitNameEn: `${packEn} ${mult}`,
        multiplierToBase: mult,
        allowBulk: true,
        allowPartial: false,
        bulkUnitPrice: wholesaleBase * mult,
        partialUnitPrice: retailBase,
      },
      {
        unitCode: baseUnitCode,
        unitNameAr: baseUnitAr,
        unitNameEn: baseUnitEn,
        multiplierToBase: 1,
        allowBulk: false,
        allowPartial: true,
        bulkUnitPrice: wholesaleBase,
        partialUnitPrice: retailBase,
      },
    ],
  };
}

export const GOLDEN_SECTOR_LIBRARIES: Record<string, GoldenSectorSkuTemplate[]> = {
  FOOD_GROCERY: [
    mkSku("GLD-FD-001", "أرز بسمتي هندي 10 كجم", "Indian Basmati Rice 10kg", "المواد الغذائية والتموين", "Food & Groceries", "BAG", "كيس 10 كجم", "10kg Bag", "BALE", "ربطة", "Bale", 4, 14500, 15500),
    mkSku("GLD-FD-002", "سكر أبيض ناعم 50 كجم", "Fine White Sugar 50kg", "المواد الغذائية والتموين", "Food & Groceries", "KG", "كجم", "Kg", "BAG", "شوال", "Sack", 50, 750, 820),
    mkSku("GLD-FD-003", "زيت طبخ نباتي 1.8 لتر", "Vegetable Cooking Oil 1.8L", "المواد الغذائية والتموين", "Food & Groceries", "PIECE", "عبوة", "Bottle", "CARTON", "كرتون", "Carton", 6, 2600, 2850),
    mkSku("GLD-FD-004", "دقيق أبيض فاخر 50 كجم", "Premium White Flour 50kg", "المواد الغذائية والتموين", "Food & Groceries", "KG", "كجم", "Kg", "BAG", "شوال", "Sack", 50, 520, 580),
    mkSku("GLD-FD-005", "حليب مجفف كامل الدسم 900 جم", "Full Cream Milk Powder 900g", "المواد الغذائية والتموين", "Food & Groceries", "PIECE", "علبة", "Tin", "CARTON", "كرتون", "Carton", 12, 4800, 5200),
    mkSku("GLD-FD-006", "معجون طماطم 135 جم", "Tomato Paste 135g", "المواد الغذائية والتموين", "Food & Groceries", "PIECE", "علبة", "Can", "CARTON", "كرتون", "Carton", 48, 220, 260),
    mkSku("GLD-FD-007", "تونة خفيفة بالزيت 185 جم", "Light Meat Tuna in Oil 185g", "المواد الغذائية والتموين", "Food & Groceries", "PIECE", "علبة", "Can", "CARTON", "كرتون", "Carton", 48, 680, 760),
    mkSku("GLD-FD-008", "معكرونة إيطالية 400 جم", "Spaghetti Pasta 400g", "المواد الغذائية والتموين", "Food & Groceries", "PIECE", "باكت", "Pack", "CARTON", "كرتون", "Carton", 20, 420, 480),
    mkSku("GLD-FD-009", "شاي أسود سيلاني 400 جم", "Ceylon Black Tea 400g", "المواد الغذائية والتموين", "Food & Groceries", "PIECE", "علبة", "Box", "CARTON", "كرتون", "Carton", 24, 2100, 2350),
    mkSku("GLD-FD-010", "فول مدمس معلب 400 جم", "Canned Fava Beans 400g", "المواد الغذائية والتموين", "Food & Groceries", "PIECE", "علبة", "Can", "CARTON", "كرتون", "Carton", 24, 380, 450),
  ],
  BEVERAGES: [
    mkSku("GLD-BV-001", "مياه شرب نقية 500 مل", "Pure Drinking Water 500ml", "المشروبات والعصائر", "Beverages & Water", "PIECE", "عبوة", "Bottle", "CARTON", "كرتون", "Carton", 24, 120, 150),
    mkSku("GLD-BV-002", "مياه شرب نقية 1.5 لتر", "Pure Drinking Water 1.5L", "المشروبات والعصائر", "Beverages & Water", "PIECE", "عبوة", "Bottle", "CARTON", "كرتون", "Carton", 12, 240, 300),
    mkSku("GLD-BV-003", "عصير مانجو طبيعي 250 مل", "Natural Mango Juice 250ml", "المشروبات والعصائر", "Beverages & Water", "PIECE", "عبوة", "Pack", "CARTON", "كرتون", "Carton", 24, 220, 270),
    mkSku("GLD-BV-004", "عصير برتقال 1 لتر", "Orange Juice 1L", "المشروبات والعصائر", "Beverages & Water", "PIECE", "عبوة", "Carton Pack", "CARTON", "كرتون", "Carton", 12, 720, 820),
    mkSku("GLD-BV-005", "مشروب غازي كولا 330 مل", "Cola Soft Drink 330ml", "المشروبات والعصائر", "Beverages & Water", "PIECE", "علبة", "Can", "CARTON", "كرتون", "Carton", 24, 320, 380),
    mkSku("GLD-BV-006", "مشروب غازي ليمون 1.25 لتر", "Lemon Soda 1.25L", "المشروبات والعصائر", "Beverages & Water", "PIECE", "عبوة", "Bottle", "BUNDLE", "شد", "Shrink Pack", 6, 650, 750),
    mkSku("GLD-BV-007", "مشروب طاقة 250 مل", "Energy Drink 250ml", "المشروبات والعصائر", "Beverages & Water", "PIECE", "علبة", "Can", "CARTON", "كرتون", "Carton", 24, 520, 620),
    mkSku("GLD-BV-008", "حليب بالشوكولاتة 200 مل", "Chocolate Milk 200ml", "المشروبات والعصائر", "Beverages & Water", "PIECE", "عبوة", "Pack", "CARTON", "كرتون", "Carton", 24, 260, 310),
    mkSku("GLD-BV-009", "شاي مثلج بالخوخ 330 مل", "Peach Iced Tea 330ml", "المشروبات والعصائر", "Beverages & Water", "PIECE", "علبة", "Can", "CARTON", "كرتون", "Carton", 24, 360, 420),
    mkSku("GLD-BV-010", "عصير تفاح صافي 250 مل", "Pure Apple Juice 250ml", "المشروبات والعصائر", "Beverages & Water", "PIECE", "عبوة", "Pack", "CARTON", "كرتون", "Carton", 24, 220, 270),
  ],
  CLEANING_HOUSEHOLD: [
    mkSku("GLD-CL-001", "مسحوق غسيل أوتوماتيك 2.5 كجم", "Automatic Washing Powder 2.5kg", "المنظفات والمستلزمات المنزلية", "Cleaning & Household", "PIECE", "كيس", "Bag", "CARTON", "كرتون", "Carton", 6, 3600, 3950),
    mkSku("GLD-CL-002", "سائل جلي بالليمون 750 مل", "Lemon Dishwashing Liquid 750ml", "المنظفات والمستلزمات المنزلية", "Cleaning & Household", "PIECE", "عبوة", "Bottle", "CARTON", "كرتون", "Carton", 12, 950, 1100),
    mkSku("GLD-CL-003", "مبيض ومطهر ملابس 1 لتر", "Bleach & Disinfectant 1L", "المنظفات والمستلزمات المنزلية", "Cleaning & Household", "PIECE", "عبوة", "Bottle", "CARTON", "كرتون", "Carton", 12, 680, 780),
    mkSku("GLD-CL-004", "منظف أرضيات برائحة الصنوبر 2 لتر", "Pine Floor Cleaner 2L", "المنظفات والمستلزمات المنزلية", "Cleaning & Household", "PIECE", "جالون", "Bottle", "CARTON", "كرتون", "Carton", 6, 1350, 1550),
    mkSku("GLD-CL-005", "صابون استحمام 125 جم", "Bath Soap Bar 125g", "المنظفات والمستلزمات المنزلية", "Cleaning & Household", "PIECE", "حبة", "Bar", "DOZEN", "درزن", "Dozen", 12, 280, 340),
    mkSku("GLD-CL-006", "شامبو شعر 400 مل", "Hair Shampoo 400ml", "المنظفات والمستلزمات المنزلية", "Cleaning & Household", "PIECE", "عبوة", "Bottle", "CARTON", "كرتون", "Carton", 12, 1650, 1850),
    mkSku("GLD-CL-007", "مناديل وجه ناعمة 200 منديل", "Facial Tissues 200 Sheets", "المنظفات والمستلزمات المنزلية", "Cleaning & Household", "PIECE", "علبة", "Box", "CARTON", "كرتون", "Carton", 36, 380, 450),
    mkSku("GLD-CL-008", "رولات مطبخ ورقية (شد 2)", "Kitchen Paper Towels 2-Roll", "المنظفات والمستلزمات المنزلية", "Cleaning & Household", "PIECE", "شدة", "Pack", "BUNDLE", "ربطة", "Bundle", 12, 720, 840),
    mkSku("GLD-CL-009", "أكياس نفايات شديدة التحمل 50 جالون", "Heavy Duty Trash Bags 50G", "المنظفات والمستلزمات المنزلية", "Cleaning & Household", "PIECE", "رول", "Roll", "CARTON", "كرتون", "Carton", 24, 650, 760),
    mkSku("GLD-CL-010", "معطر جو بخاخ 300 مل", "Air Freshener Spray 300ml", "المنظفات والمستلزمات المنزلية", "Cleaning & Household", "PIECE", "عبوة", "Can", "DOZEN", "درزن", "Dozen", 12, 1100, 1280),
  ],
  HARDWARE: [
    mkSku("GLD-HW-001", "أسمنت بورتلاندي عادي 50 كجم", "Portland Cement 50kg", "الأدوات ومواد البناء", "Hardware & Building", "BAG", "كيس", "Bag", "PALLET", "طبلية", "Pallet", 40, 4200, 4500),
    mkSku("GLD-HW-002", "دهان مائي أبيض مطفي 18 لتر", "Matte White Emulsion Paint 18L", "الأدوات ومواد البناء", "Hardware & Building", "PIECE", "سطل", "Bucket", "PALLET", "طبلية", "Pallet", 24, 16500, 18000),
    mkSku("GLD-HW-003", "سلك كهرباء نحاس 2.5 مم (لفة 100م)", "Copper Electrical Cable 2.5mm 100m", "الأدوات ومواد البناء", "Hardware & Building", "ROLL", "لفة", "Roll", "CARTON", "كرتون", "Carton", 4, 24000, 26000),
    mkSku("GLD-HW-004", "مفتاح كهرباء مزدوج جداري", "Double Wall Light Switch", "الأدوات ومواد البناء", "Hardware & Building", "PIECE", "حبة", "Piece", "DOZEN", "درزن", "Dozen", 12, 950, 1150),
    mkSku("GLD-HW-005", "لمبة LED موفرة 18 وات", "LED Energy Saving Bulb 18W", "الأدوات ومواد البناء", "Hardware & Building", "PIECE", "حبة", "Piece", "CARTON", "كرتون", "Carton", 20, 750, 900),
    mkSku("GLD-HW-006", "مواسير PVC ضغط عالي 1 بوصة (6م)", "High Pressure PVC Pipe 1in 6m", "الأدوات ومواد البناء", "Hardware & Building", "PIECE", "ماسورة", "Pipe", "BUNDLE", "شدة", "Bundle", 10, 2200, 2500),
    mkSku("GLD-HW-007", "سيليكون لاصق شفاف 280 مل", "Clear Silicone Sealant 280ml", "الأدوات ومواد البناء", "Hardware & Building", "PIECE", "عبوة", "Tube", "CARTON", "كرتون", "Carton", 24, 1100, 1300),
    mkSku("GLD-HW-008", "شريط لاصق كهربائي عازل", "Electrical Insulation Tape", "الأدوات ومواد البناء", "Hardware & Building", "PIECE", "لفة", "Roll", "DOZEN", "درزن", "Dozen", 10, 250, 320),
    mkSku("GLD-HW-009", "قفل باب نحاسي أمان عالي", "Heavy Duty Brass Door Lock", "الأدوات ومواد البناء", "Hardware & Building", "PIECE", "حبة", "Piece", "BOX", "صندوق", "Box", 12, 4500, 5200),
    mkSku("GLD-HW-010", "مفك براغي مزدوج احترافي", "Pro Dual Screwdriver", "الأدوات ومواد البناء", "Hardware & Building", "PIECE", "حبة", "Piece", "DOZEN", "درزن", "Dozen", 12, 850, 1050),
  ],
  ELECTRONICS_ACCESSORIES: [
    mkSku("GLD-EL-001", "شاحن سريع 65 وات منفذين Type-C", "65W Dual USB-C Fast Charger", "الإلكترونيات والإكسسوارات", "Electronics & Accessories", "PIECE", "حبة", "Piece", "BOX", "صندوق", "Box", 20, 6200, 7200),
    mkSku("GLD-EL-002", "كابل شحن Type-C مضفر 1.5م", "Braided USB-C Cable 1.5m", "الإلكترونيات والإكسسوارات", "Electronics & Accessories", "PIECE", "حبة", "Piece", "DOZEN", "درزن", "Dozen", 12, 1200, 1500),
    mkSku("GLD-EL-003", "باور بانك 20,000 مللي أمبير", "Power Bank 20,000mAh Fast Charge", "الإلكترونيات والإكسسوارات", "Electronics & Accessories", "PIECE", "حبة", "Piece", "CARTON", "كرتون", "Carton", 10, 11500, 13200),
    mkSku("GLD-EL-004", "سماعة بلوتوث لاسلكية TWS", "Wireless TWS Bluetooth Earbuds", "الإلكترونيات والإكسسوارات", "Electronics & Accessories", "PIECE", "حبة", "Piece", "BOX", "صندوق", "Box", 12, 7800, 9200),
    mkSku("GLD-EL-005", "حامل جوال مغناطيسي للسيارة", "Magnetic Car Phone Mount", "الإلكترونيات والإكسسوارات", "Electronics & Accessories", "PIECE", "حبة", "Piece", "DOZEN", "درزن", "Dozen", 12, 1800, 2200),
    mkSku("GLD-EL-006", "زجاج حماية شاشة 9H مقوى", "Tempered Glass Screen Protector 9H", "الإلكترونيات والإكسسوارات", "Electronics & Accessories", "PIECE", "حبة", "Piece", "BOX", "صندوق", "Box", 25, 450, 650),
    mkSku("GLD-EL-007", "توصيلة كهرباء 6 منافذ مع USB", "6-Outlet Power Strip with USB", "الإلكترونيات والإكسسوارات", "Electronics & Accessories", "PIECE", "حبة", "Piece", "CARTON", "كرتون", "Carton", 12, 4800, 5600),
    mkSku("GLD-EL-008", "فلاش ميموري 64 جيجابايت USB 3.0", "64GB USB 3.0 Flash Drive", "الإلكترونيات والإكسسوارات", "Electronics & Accessories", "PIECE", "حبة", "Piece", "DOZEN", "درزن", "Dozen", 12, 2600, 3100),
    mkSku("GLD-EL-009", "ماوس لاسلكي بصري صامت", "Silent Wireless Optical Mouse", "الإلكترونيات والإكسسوارات", "Electronics & Accessories", "PIECE", "حبة", "Piece", "BOX", "صندوق", "Box", 20, 3200, 3800),
    mkSku("GLD-EL-010", "سماعة رأس سلكية مع مايكروفون", "Wired Headset with Microphone", "الإلكترونيات والإكسسوارات", "Electronics & Accessories", "PIECE", "حبة", "Piece", "BOX", "صندوق", "Box", 12, 4200, 4900),
  ],
};

// Map alias sector codes onto curated libraries
const SECTOR_LIBRARY_ALIASES: Record<string, string> = {
  FMCG_GROCERY: "FOOD_GROCERY",
  GRAINS_OILS: "FOOD_GROCERY",
  BEVERAGES_WATER: "BEVERAGES",
  HOUSEHOLD_CLEANING: "CLEANING_HOUSEHOLD",
  CONSTRUCTION_HARDWARE: "HARDWARE",
  PACKAGING: "CLEANING_HOUSEHOLD",
};

export function getGoldenSectorLibrary(presetCode: string): GoldenSectorSkuTemplate[] {
  const code = String(presetCode || "FOOD_GROCERY").trim().toUpperCase();
  const resolved = SECTOR_LIBRARY_ALIASES[code] || code;
  return GOLDEN_SECTOR_LIBRARIES[resolved] || GOLDEN_SECTOR_LIBRARIES.FOOD_GROCERY;
}

export function buildGoldenSectorLibraryWorkbookBuffer(presetCode: string): {
  fileName: string;
  buffer: Buffer;
} {
  const code = String(presetCode || "FOOD_GROCERY").trim().toUpperCase();
  const rows = getGoldenSectorLibrary(code);
  const sheetData = rows.map((item) => {
    const primaryPack = item.conversions.find((c) => c.multiplierToBase > 1) || item.conversions[0];
    return {
      sku: item.sku,
      nameAr: item.nameAr,
      nameEn: item.nameEn,
      category: item.categoryAr,
      baseUnit: item.baseUnitAr,
      packUnitCode: primaryPack?.unitCode || item.baseUnitCode,
      packUnitName: primaryPack?.unitNameAr || item.baseUnitAr,
      multiplierToBase: primaryPack?.multiplierToBase || 1,
      allowBulk: true,
      allowPartial: true,
      bulkUnitPrice: primaryPack?.bulkUnitPrice || item.wholesalePrice,
      partialUnitPrice: item.retailPrice,
      purchasePrice: item.costPrice,
      minSellPrice: item.minSellPrice,
      status: "ACTIVE",
    };
  });

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(sheetData);
  XLSX.utils.book_append_sheet(wb, ws, "GoldenCatalog");
  const buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
  return {
    fileName: `uas-golden-catalog-${code.toLowerCase()}.xlsx`,
    buffer,
  };
}

/**
 * Opt-in idempotent seeding of a Golden Sector SKU starter library into the active tenant DB only.
 * Safely skips existing SKUs and writes an audit entry.
 */
export async function seedGoldenSectorLibraryTx(
  tx: Prisma.TransactionClient,
  params: {
    presetCode: string;
    actor: { userId: string | null; userDisplay: string; userRole: string };
  }
): Promise<{
  presetCode: string;
  createdCount: number;
  skippedCount: number;
  totalInLibrary: number;
  createdSkus: string[];
}> {
  const code = String(params.presetCode || "FOOD_GROCERY").trim().toUpperCase();
  const preset =
    COMMERCIAL_SECTOR_PRESETS.find((p) => p.code === code) || COMMERCIAL_SECTOR_PRESETS[0];
  const templates = getGoldenSectorLibrary(code);

  const existingRows = await tx.inventoryItem.findMany({
    where: { sku: { in: templates.map((t) => t.sku) } },
    select: { sku: true },
  });
  const existingSkuSet = new Set(existingRows.map((r) => r.sku));

  const createdSkus: string[] = [];
  let skippedCount = 0;

  for (const tpl of templates) {
    if (existingSkuSet.has(tpl.sku)) {
      skippedCount += 1;
      continue;
    }

    const cat = await resolveOrCreateCustomCategoryTx(tx, {
      categoryCode: preset.defaultCategoryCode,
      customCategoryName: tpl.categoryAr,
    });
    const baseUom = await resolveOrCreateCustomUomTx(tx, {
      unitCode: tpl.baseUnitCode,
      customUnitLabel: tpl.baseUnitAr,
    });

    const item = await tx.inventoryItem.create({
      data: {
        sku: tpl.sku,
        nameAr: tpl.nameAr,
        nameEn: tpl.nameEn,
        categoryId: cat?.id ?? null,
        baseUnitId: baseUom.id,
        sectorType: "COMMERCIAL",
        purchasePrice: tpl.costPrice,
        wholesalePrice: tpl.wholesalePrice,
        retailPrice: tpl.retailPrice,
        minSellPrice: tpl.minSellPrice,
        allowBulk: true,
        allowPartial: true,
        isActive: true,
        status: "ACTIVE",
      },
    });

    for (let idx = 0; idx < tpl.conversions.length; idx++) {
      const conv = tpl.conversions[idx];
      const uom = await resolveOrCreateCustomUomTx(tx, {
        unitCode: conv.unitCode,
        customUnitLabel: conv.unitNameAr,
      });
      await tx.itemUnitConversion.upsert({
        where: { itemId_unitId: { itemId: item.id, unitId: uom.id } },
        update: {},
        create: {
          itemId: item.id,
          unitId: uom.id,
          unitCode: conv.unitCode,
          unitName: conv.unitNameAr,
          factorToBase: conv.multiplierToBase,
          multiplierToBase: conv.multiplierToBase,
          allowBulk: conv.allowBulk,
          allowPartial: conv.allowPartial,
          bulkUnitPrice: conv.bulkUnitPrice,
          partialUnitPrice: conv.partialUnitPrice,
          sellPrice: conv.allowBulk ? conv.bulkUnitPrice : conv.partialUnitPrice,
          sortOrder: idx,
          isActive: true,
          isDefaultSalesUnit: idx === 0,
        },
      });
    }

    createdSkus.push(tpl.sku);
  }

  await appendAuditLogTx(tx, {
    userId: params.actor.userId || "system",
    userDisplay: params.actor.userDisplay || "مسؤول المخزون",
    userRole: params.actor.userRole || "ADMIN",
    actionType: "SEED_GOLDEN_SECTOR_LIBRARY",
    entityReference: `GoldenPreset:${code}`,
    details: `استيراد مكتبة الأصناف القطاعية (${preset.nameAr}): أُضيف ${createdSkus.length} صنف وتم تخطي ${skippedCount} صنف موجود مسبقاً`,
  });

  return {
    presetCode: code,
    createdCount: createdSkus.length,
    skippedCount,
    totalInLibrary: templates.length,
    createdSkus,
  };
}
