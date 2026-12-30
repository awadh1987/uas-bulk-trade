import crypto from "node:crypto";
import * as XLSX from "xlsx";
import { safeReadWorkbook, sanitizeSpreadsheetMatrix } from "@/lib/security/safeXlsx";
import type { Prisma } from "@prisma/client";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import { parseAccountingSettings } from "@/lib/accountingSettings";
import { postJournalEntry } from "@/lib/accounting/ledgerService";
import { resolveInventoryGlAccountSpec } from "@/lib/inventoryGlBridge";
import {
  normalizeTagsInput,
  resolveOrCreateCustomCategoryTx,
  resolveOrCreateCustomUomTx,
  resolveOrCreateCustomWarehouseTx,
} from "@/lib/catalog/intensiveCatalogEngine";
import { dDiv, dMul, dSub, round2Decimal, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";
import {
  normalizeArabicDigits,
  parseBatchCodesList,
  parseFlexibleDateToYmd,
  slugifyLookupCode,
} from "@/lib/multiUnitInventoryEngine";
import {
  ensureItemDefaultStockBucketTx,
  normalizeCatalogBarcode,
  normalizeCatalogSku,
  syncInventoryItemToPortalBoardTx,
} from "@/lib/catalog/unifiedCatalogService";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { detectBarcodeSymbology, generateBarcodeValue } from "@/lib/barcode/barcodeEngine";
import {
  buildGalleryFromUrls,
  isSafeItemMediaUrl,
  MAX_ITEM_GALLERY_IMAGES,
  normalizeMediaGallery,
  serializeMediaGallery,
  type ItemMediaEntry,
} from "@/lib/itemMediaTypes";

export const DEFAULT_IMPORT_CHUNK_SIZE = 250;
export const AUTO_UNLIMITED_CHUNK_SIZE = 500;
export const MIN_IMPORT_CHUNK_SIZE = 25;
export const MAX_IMPORT_CHUNK_SIZE = 1000;
export const DEFAULT_DRY_RUN_PREVIEW_WARNING_THRESHOLD = 1000;
export const MAX_TOTAL_IMPORT_ROWS = 100000;

export type BarcodeDuplicatePolicy =
  | "STRICT_UNIQUE"
  | "WARN_ON_VARIANT_BARCODE"
  | "ALLOW_PACK_VARIANT_BARCODE"
  | "AUTO_RECODE_DUPLICATES";

export function normalizeBarcodeDuplicatePolicy(raw: unknown): BarcodeDuplicatePolicy {
  const s = String(raw ?? "").trim().toUpperCase();
  if (s === "WARN_ON_VARIANT_BARCODE") return "WARN_ON_VARIANT_BARCODE";
  if (s === "ALLOW_PACK_VARIANT_BARCODE") return "ALLOW_PACK_VARIANT_BARCODE";
  if (s === "AUTO_RECODE_DUPLICATES") return "AUTO_RECODE_DUPLICATES";
  return "STRICT_UNIQUE";
}

export function resolveImportChunkConfig(raw: unknown): {
  mode: "UNLIMITED_AUTO" | "FIXED";
  chunkSize: number;
} {
  const s = String(raw ?? "").trim().toUpperCase();
  if (s === "UNLIMITED" || s === "ALL" || s === "AUTO" || s === "0") {
    return { mode: "UNLIMITED_AUTO", chunkSize: AUTO_UNLIMITED_CHUNK_SIZE };
  }
  const n = typeof raw === "number" ? raw : Number(s);
  if (!Number.isFinite(n) || n <= 0) {
    return { mode: "FIXED", chunkSize: DEFAULT_IMPORT_CHUNK_SIZE };
  }
  return {
    mode: "FIXED",
    chunkSize: Math.max(MIN_IMPORT_CHUNK_SIZE, Math.min(MAX_IMPORT_CHUNK_SIZE, Math.floor(n))),
  };
}

export function normalizeImportChunkSize(raw: unknown): number {
  return resolveImportChunkConfig(raw).chunkSize;
}

function stripVariantSkuSuffix(sku: string): string {
  return sku.replace(/[-_](?:V|VAR|VER|PK|PACK|CTN|CARTON|BOX|UNIT|PCS|U|P)\d*$/i, "");
}

/**
 * Returns true when two distinct SKUs belong to the same parent/variant family
 * (e.g. `1010001-V2` -> `1010001`, `1010001-V1` <-> `1010001-V2`, `1010001_PK` -> `1010001`).
 */
export function isVariantSkuOf(sku: string, ownerSku: string): boolean {
  const a = normalizeCatalogSku(sku);
  const b = normalizeCatalogSku(ownerSku);
  if (!a || !b || a === b) return false;
  if (a.startsWith(`${b}-`) || a.startsWith(`${b}_`) || b.startsWith(`${a}-`) || b.startsWith(`${a}_`)) {
    return true;
  }
  const stemA = stripVariantSkuSuffix(a);
  const stemB = stripVariantSkuSuffix(b);
  return stemA.length >= 3 && stemA === stemB;
}

export type CatalogImportField =
  | "sku"
  | "barcode"
  | "nameAr"
  | "nameEn"
  | "brand"
  | "category"
  | "subCategory"
  | "tags"
  | "baseUnit"
  | "packUnitCode"
  | "packUnitName"
  | "multiplierToBase"
  | "allowBulk"
  | "allowPartial"
  | "bulkUnitPrice"
  | "partialUnitPrice"
  | "sellPrice"
  | "purchasePrice"
  | "minSellPrice"
  | "dispatchCost"
  | "taxRate"
  | "minOrderQty"
  | "stepQty"
  | "minStockAlert"
  | "openingQtyBase"
  | "warehouseName"
  | "optionGroupName"
  | "optionValues"
  | "offerTitle"
  | "offerDiscountPct"
  | "trackBatchOrLot"
  | "trackExpiry"
  | "expiryDate"
  | "status"
  | "whZone"
  | "zoneLocation"
  | "zoneBin"
  | "storageAddress"
  | "batchCode"
  | "supplierBatchCode"
  | "productionDate"
  | "shipmentRef"
  | "countryOfOrigin"
  | "imageUrl"
  | "galleryUrls"
  | "shortVideoUrl";

const OPTIONAL_EXTRA_COLUMNS: Array<{ key: CatalogImportField; headerAr: string; aliases: string[] }> = [
  { key: "whZone", headerAr: "المنطقة المخزنية", aliases: ["whzone", "wh_zone", "zone", "المنطقة", "النطاق"] },
  { key: "zoneLocation", headerAr: "الموقع", aliases: ["zonelocation", "zone_location", "location", "rack", "shelf", "الموقع", "الرف", "الممر"] },
  { key: "zoneBin", headerAr: "الخانة", aliases: ["zonebin", "zone_bin", "bin", "الخانة", "الصندوق"] },
  {
    key: "storageAddress",
    headerAr: "عنوان التخزين",
    aliases: [
      "storageaddress",
      "storage_address",
      "storage_location",
      "bin_location",
      "warehouse_location",
      "عنوان التخزين",
      "عنوان_التخزين",
      "موقع التخزين",
      "موقع_التخزين",
      "مكان التخزين",
      "العنوان المخزني",
    ],
  },
  { key: "batchCode", headerAr: "رقم الدفعة", aliases: ["batchcode", "batch_code", "batchcodes", "batch_codes", "lot", "lotnumber", "رقم الدفعة", "التشغيلة", "الدفعة"] },
  { key: "supplierBatchCode", headerAr: "تشغيلة المورد", aliases: ["supplierbatchcode", "supplier_batch_code", "supplierlot", "تشغيلة المورد"] },
  { key: "productionDate", headerAr: "تاريخ الإنتاج", aliases: ["productiondate", "production_date", "mfgdate", "manufacturedat", "تاريخ الإنتاج", "تاريخ_الإنتاج", "تاريخ الانتاج", "الإنتاج", "prod_date"] },
  { key: "shipmentRef", headerAr: "مرجع الشحنة", aliases: ["shipmentref", "shipment_ref", "manifestref", "رقم الشحنة", "مرجع الشحنة"] },
  { key: "countryOfOrigin", headerAr: "بلد المنشأ", aliases: ["countryoforigin", "country_of_origin", "origin", "country", "madein", "made_in", "بلد المنشأ", "بلد_المنشأ", "المنشأ", "دولة المنشأ", "بلد الصنع"] },
  { key: "sellPrice", headerAr: "سعر البيع", aliases: ["sellprice", "sell_price", "sellingprice", "selling_price", "saleprice", "sale_price", "unitprice", "unit_price", "price", "سعر البيع", "سعر_البيع", "سعر بيع", "سعر_البيع_ريال_يمني", "سعر البيع ريال يمني", "السعر", "سعر الوحدة"] },
  { key: "dispatchCost", headerAr: "تكلفة التوصيل", aliases: ["dispatchcost", "dispatch_cost", "shippingcost", "shipping_cost", "deliverycost", "تكلفة التوصيل", "تكلفة_التوصيل", "تكلفة الشحن", "أجور النقل"] },
  { key: "taxRate", headerAr: "نسبة الضريبة %", aliases: ["taxrate", "tax_rate", "vat", "vatrate", "vat_rate", "الضريبة", "نسبة الضريبة", "نسبة_الضريبة", "ضريبة القيمة المضافة"] },
  { key: "imageUrl", headerAr: "رابط الصورة", aliases: ["imageurl", "image_url", "image", "photo", "thumbnail", "صورة الصنف", "رابط الصورة"] },
  { key: "galleryUrls", headerAr: "روابط معرض الصور (gallery_urls)", aliases: ["gallery_urls", "galleryurls", "gallery", "images", "image_urls", "media_gallery", "صور الصنف", "معرض الصور", "روابط الصور"] },
  { key: "shortVideoUrl", headerAr: "رابط فيديو قصير ≤15ث (short_video_url)", aliases: ["short_video_url", "shortvideourl", "video_url", "videourl", "video", "فيديو الصنف", "رابط الفيديو", "فيديو قصير"] },
];

export interface CatalogTemplateColumn {
  key: CatalogImportField;
  headerEn: string;
  headerAr: string;
  aliases: string[];
}

export const CATALOG_TEMPLATE_COLUMNS: CatalogTemplateColumn[] = [
  { key: "sku", headerEn: "sku", headerAr: "رمز الصنف (SKU)", aliases: ["sku", "item_code", "product_code", "code", "رمز الصنف", "رمز_الصنف", "كود الصنف", "رقم الصنف", "الكود", "الرمز"] },
  { key: "barcode", headerEn: "barcode", headerAr: "الباركود", aliases: ["barcode", "bar_code", "gtin", "ean", "upc", "الباركود", "باركود", "رمز الباركود", "رقم الباركود"] },
  { key: "nameAr", headerEn: "nameAr", headerAr: "اسم الصنف (عربي)", aliases: ["namear", "name_ar", "titlear", "item_name", "product_name", "name", "اسم الصنف", "اسم_الصنف", "الاسم", "اسم المنتج", "اسم المادة", "الصنف", "البيان"] },
  { key: "nameEn", headerEn: "nameEn", headerAr: "اسم الصنف (إنجليزي)", aliases: ["nameen", "name_en", "titleen", "english_name", "الاسم الانجليزي", "الاسم بالإنجليزية"] },
  { key: "brand", headerEn: "brand", headerAr: "العلامة التجارية", aliases: ["brand", "producercompany", "producer_company", "producer", "manufacturer", "supplier", "vendor", "العلامة التجارية", "الماركة", "الشركة المنتجة", "الشركة_المنتجة", "الشركة المصنعة", "المصنع", "المنتج", "المورد"] },
  { key: "category", headerEn: "category", headerAr: "التصنيف الرئيسي", aliases: ["category", "categorylabel", "category_name", "main_category", "group", "التصنيف", "التصنيف الرئيسي", "الفئة", "المجموعة", "القسم", "نوع البضاعة"] },
  { key: "subCategory", headerEn: "subCategory", headerAr: "التصنيف الفرعي", aliases: ["subcategory", "sub_category", "التصنيف الفرعي"] },
  { key: "tags", headerEn: "tags", headerAr: "الوسوم", aliases: ["tags", "keywords", "الوسوم"] },
  { key: "baseUnit", headerEn: "baseUnit", headerAr: "الوحدة الأساسية", aliases: ["baseunit", "base_unit", "uom", "unit", "unit_of_measure", "measure_unit", "الوحدة الأساسية", "وحدة القياس", "وحدة_القياس", "الوحدة", "وحدة الصنف", "وحدة الأساس"] },
  { key: "packUnitCode", headerEn: "packUnitCode", headerAr: "كود وحدة التعبئة", aliases: ["packunitcode", "unitcode", "كود الوحدة"] },
  { key: "packUnitName", headerEn: "packUnitName", headerAr: "اسم وحدة التعبئة", aliases: ["packunitname", "unitname", "unitlabel", "pack_unit", "bulk_unit", "وحدة التعبئة", "وحدة الجملة", "اسم وحدة التعبئة", "التعبئة"] },
  { key: "multiplierToBase", headerEn: "multiplierToBase", headerAr: "معامل التحويل للأساسي", aliases: ["multipliertobase", "factortobase", "multiplier", "conversion_factor", "pack_size", "معامل التحويل", "المعامل", "شد التعبئة", "عدد الحبات", "سعة العبوة"] },
  { key: "allowBulk", headerEn: "allowBulk", headerAr: "تفعيل الجملة", aliases: ["allowbulk", "allow_bulk", "جملة", "تفعيل الجملة", "بيع بالجملة"] },
  { key: "allowPartial", headerEn: "allowPartial", headerAr: "تفعيل التجزئة", aliases: ["allowpartial", "allow_partial", "تجزئة", "تفعيل التجزئة", "بيع بالتجزئة"] },
  { key: "bulkUnitPrice", headerEn: "bulkUnitPrice", headerAr: "سعر الجملة", aliases: ["bulkunitprice", "bulk_price", "bulk_sell_price", "bulk_selling_price", "wholesale", "wholesaleprice", "wholesale_price", "wholesale_sell_price", "wholesale_selling_price", "wholesale_unit_price", "price_wholesale", "سعر الجملة", "سعر_الجملة", "سعر جملة", "سعر_البيع_جملة", "سعر البيع جملة", "سعر بيع جملة", "سعر بيع الجملة", "سعر_البيع_بالجملة", "سعر البيع بالجملة", "سعر بيع بالجملة", "سعر_البيع_جملة_ريال_يمني", "سعر البيع جملة ريال يمني", "سعر الجملة ريال يمني", "سعر الجملة للوحدة", "سعر الجملة للوحدة الكبرى", "سعر وحدة الجملة", "سعر الوحدة جملة", "سعر الكرتون", "بيع جملة"] },
  { key: "partialUnitPrice", headerEn: "partialUnitPrice", headerAr: "سعر التجزئة للوحدة الأساسية", aliases: ["partialunitprice", "partial_price", "partial_sell_price", "partial_selling_price", "retail", "retailprice", "retail_price", "retail_sell_price", "retail_selling_price", "retail_unit_price", "price_retail", "consumer_price", "سعر التجزئة", "سعر_التجزئة", "سعر تجزئة", "سعر_البيع_تجزئة", "سعر البيع تجزئة", "سعر بيع تجزئة", "سعر بيع التجزئة", "سعر_البيع_بالتجزئة", "سعر البيع بالتجزئة", "سعر بيع بالتجزئة", "سعر_البيع_تجزئة_ريال_يمني", "سعر البيع تجزئة ريال يمني", "سعر التجزئة ريال يمني", "سعر التجزئة للوحدة", "سعر الوحدة تجزئة", "سعر المفرد", "سعر البيع مفرد", "سعر بيع مفرد", "سعر القطعة", "سعر الحبة", "سعر المستهلك", "بيع تجزئة"] },
  { key: "purchasePrice", headerEn: "purchasePrice", headerAr: "سعر التكلفة الأساسي (داخلي)", aliases: ["purchaseprice", "purchase_price", "purchase_cost", "buying_price", "buy_price", "cost_price", "unit_cost", "supplier_price", "cost", "التكلفة", "سعر التكلفة", "سعر_التكلفة", "سعر تكلفة", "سعر التكلفة الأساسي", "سعر التكلفة ريال يمني", "سعر الشراء", "سعر_الشراء", "سعر شراء", "سعر_الشراء_ريال_يمني", "سعر الشراء ريال يمني", "تكلفة الوحدة", "تكلفة الشراء", "تكلفة الصنف", "سعر المورد", "شراء"] },
  { key: "minSellPrice", headerEn: "minSellPrice", headerAr: "الحد الأدنى لسعر البيع", aliases: ["minsellprice", "min_sell_price", "min_sale_price", "floor_price", "أقل سعر بيع", "الحد الأدنى لسعر البيع", "ادنى سعر بيع", "أدنى سعر بيع"] },
  { key: "minOrderQty", headerEn: "minOrderQty", headerAr: "الحد الأدنى للطلب", aliases: ["minorderqty", "min_qty", "الحد الأدنى", "الحد الأدنى للطلب"] },
  { key: "stepQty", headerEn: "stepQty", headerAr: "خطوة الطلب", aliases: ["stepqty", "step_qty", "الزيادة", "خطوة الطلب"] },
  { key: "minStockAlert", headerEn: "minStockAlert", headerAr: "حد إعادة الطلب", aliases: ["minstockalert", "reorderpoint", "reorder_level", "min_stock", "minimum_stock", "low_stock_threshold", "حد التنبيه", "الحد الأدنى للمخزون", "الحد_الأدنى_للمخزون", "حد المخزون الأدنى"] },
  { key: "openingQtyBase", headerEn: "openingQtyBase", headerAr: "الرصيد الافتتاحي (أساسي)", aliases: ["openingqtybase", "openingqty", "available_qty", "stock_qty", "stock", "on_hand", "quantity", "qty", "الرصيد الافتتاحي", "الكمية المتوفرة", "الكمية_المتوفرة", "الكمية المتاحة", "الكمية الحالية", "الكمية", "الرصيد", "المخزون المتوفر", "رصيد المخزون"] },
  { key: "warehouseName", headerEn: "warehouseName", headerAr: "المستودع", aliases: ["warehousename", "warehouse", "المستودع", "المخزن"] },
  { key: "optionGroupName", headerEn: "optionGroupName", headerAr: "مجموعة الخيارات", aliases: ["optiongroupname", "optiongroup", "مجموعة الخيارات"] },
  { key: "optionValues", headerEn: "optionValues", headerAr: "قيم الخيارات", aliases: ["optionvalues", "options", "الخيارات"] },
  { key: "offerTitle", headerEn: "offerTitle", headerAr: "عنوان العرض الخاص", aliases: ["offertitle", "offer", "العرض الخاص"] },
  { key: "offerDiscountPct", headerEn: "offerDiscountPct", headerAr: "نسبة خصم العرض %", aliases: ["offerdiscountpct", "discountpct", "نسبة الخصم"] },
  { key: "trackBatchOrLot", headerEn: "trackBatchOrLot", headerAr: "تتبع التشغيلة", aliases: ["trackbatchorlot", "tracklot", "تتبع التشغيلة"] },
  { key: "trackExpiry", headerEn: "trackExpiry", headerAr: "تتبع الصلاحية", aliases: ["trackexpiry", "تتبع الصلاحية"] },
  { key: "expiryDate", headerEn: "expiryDate", headerAr: "تاريخ الانتهاء YYYY-MM-DD", aliases: ["expirydate", "exp_date", "expires_at", "expiration_date", "تاريخ الانتهاء", "تاريخ_الانتهاء", "تاريخ الصلاحية", "انتهاء الصلاحية", "الانتهاء"] },
  { key: "status", headerEn: "status", headerAr: "الحالة", aliases: ["status", "الحالة"] },
];

export const SAMPLE_TEMPLATE_ROWS: Array<Partial<Record<CatalogImportField, string | number | boolean>>> = [
  {
    sku: "FOOD-RICE-001",
    barcode: "6291001001011",
    nameAr: "أرز بسمتي هندي فاخر 10 كجم",
    nameEn: "Basmati Rice 10kg Premium",
    brand: "السندباد",
    category: "الحبوب والدقيق والزيوت",
    subCategory: "أرز بسمتي",
    tags: "أرز، بسمتي، تموين",
    baseUnit: "كجم",
    packUnitCode: "BAG",
    packUnitName: "كيس 10 كجم",
    multiplierToBase: 10,
    allowBulk: true,
    allowPartial: true,
    bulkUnitPrice: 9500,
    partialUnitPrice: 1050,
    purchasePrice: 7800,
    minOrderQty: 1,
    stepQty: 1,
    minStockAlert: 50,
    openingQtyBase: 200,
    warehouseName: "المستودع الرئيسي",
    optionGroupName: "الوزن",
    optionValues: "10 كجم، 5 كجم",
    offerTitle: "خصم الكميات التموينية 5%",
    offerDiscountPct: 5,
    trackBatchOrLot: true,
    trackExpiry: true,
    expiryDate: "2028-06-30",
    status: "ACTIVE",
  },
  {
    sku: "BEV-WATER-500",
    barcode: "6291002002022",
    nameAr: "مياه معدنية نقية 500 مل",
    nameEn: "Pure Mineral Water 500ml",
    brand: "شملان",
    category: "المشروبات والعصائر",
    subCategory: "مياه شرب",
    tags: "مياه، مشروبات، كرتون",
    baseUnit: "حبة",
    packUnitCode: "CARTON",
    packUnitName: "كرتون 24 عبوة",
    multiplierToBase: 24,
    allowBulk: true,
    allowPartial: true,
    bulkUnitPrice: 2400,
    partialUnitPrice: 120,
    purchasePrice: 80,
    minOrderQty: 1,
    stepQty: 1,
    minStockAlert: 120,
    openingQtyBase: 480,
    warehouseName: "المستودع الرئيسي",
    optionGroupName: "التعبئة",
    optionValues: "كرتون 24، شيد 12",
    offerTitle: "",
    offerDiscountPct: 0,
    trackBatchOrLot: false,
    trackExpiry: true,
    expiryDate: "2028-12-31",
    status: "ACTIVE",
  },
  {
    sku: "CLN-DET-3KG",
    barcode: "6291003003033",
    nameAr: "مسحوق غسيل مركز 3 كجم",
    nameEn: "Concentrated Detergent Powder 3kg",
    brand: "النسيم",
    category: "المنظفات والمستلزمات المنزلية",
    subCategory: "مساحيق الغسيل",
    tags: "منظفات، غسيل، جملة",
    baseUnit: "حبة",
    packUnitCode: "CARTON",
    packUnitName: "كرتون 6 عبوات",
    multiplierToBase: 6,
    allowBulk: true,
    allowPartial: false,
    bulkUnitPrice: 13200,
    partialUnitPrice: 0,
    purchasePrice: 1850,
    minOrderQty: 2,
    stepQty: 1,
    minStockAlert: 30,
    openingQtyBase: 60,
    warehouseName: "المستودع الرئيسي",
    optionGroupName: "الرائحة",
    optionValues: "لافندر، ليمون",
    offerTitle: "عرض النظافة الأسبوعي",
    offerDiscountPct: 7.5,
    trackBatchOrLot: true,
    trackExpiry: false,
    expiryDate: "",
    status: "ACTIVE",
  },
];

export interface ImportFieldDiff {
  field: string;
  before: unknown;
  after: unknown;
}

export interface ImportUpdatedItemSnapshot {
  nameAr: string;
  nameEn: string;
  brand: string | null;
  barcode: string | null;
  wholesalePrice: number;
  retailPrice: number;
  purchasePrice: number;
  minOrderQty: number;
  minStockAlert: number;
  status: string;
  isActive: boolean;
  archivedAt: string | null;
  imageUrl: string | null;
  mediaGalleryJson: string;
  shortVideoUrl: string | null;
}

export interface ImportDiffSummary {
  createCount: number;
  updateCount: number;
  conflictCount: number;
  duplicateSkuInFileCount: number;
  duplicateSkuDbCount: number;
  duplicateBarcodeCount: number;
  mediaValidationErrorCount: number;
  otherInvalidCount: number;
  reactivateCount: number;
  unchangedUpdateCount: number;
}

export interface ImportChunkProgress {
  chunked: boolean;
  chunkSize: number;
  totalChunks: number;
  completedChunks: number[];
  completedChunksCount: number;
  processedRows: number;
  totalFileRows: number;
  nextChunkIndex: number | null;
  failedChunkIndex?: number | null;
  lastError?: string | null;
}

export interface NormalizedImportRow {
  rowNumber: number;
  raw: Record<string, unknown>;
  diffAction: "CREATE" | "UPDATE";
  existingItemId?: string | null;
  changedFields?: ImportFieldDiff[];
  willReactivate?: boolean;
  sku: string;
  barcode: string | null;
  nameAr: string;
  nameEn: string;
  brand: string | null;
  category: string | null;
  subCategory: string | null;
  tags: string[];
  baseUnit: string;
  packUnitCode: string | null;
  packUnitName: string | null;
  multiplierToBase: number;
  allowBulk: boolean;
  allowPartial: boolean;
  bulkUnitPrice: number | null;
  partialUnitPrice: number | null;
  purchasePrice: number;
  minSellPrice: number;
  dispatchCost?: number;
  taxRate?: number;
  minOrderQty: number;
  stepQty: number;
  minStockAlert: number;
  openingQtyBase: number;
  warehouseName: string | null;
  optionGroupName: string | null;
  optionValues: string[];
  offerTitle: string | null;
  offerDiscountPct: number;
  trackBatchOrLot: boolean;
  trackExpiry: boolean;
  expiryDate: string | null;
  productionDate?: string | null;
  whZone?: string | null;
  zoneLocation?: string | null;
  zoneBin?: string | null;
  batchCodes?: string[];
  supplierBatchCode?: string | null;
  shipmentRef?: string | null;
  countryOfOrigin?: string | null;
  imageUrl?: string | null;
  galleryEntries?: ItemMediaEntry[];
  shortVideoUrl?: string | null;
  proposedUnitConversion?: {
    packUnitName: string;
    multiplierToBase: number | null;
    sourceHint: string;
    requiresConfirmation: boolean;
  } | null;
  pricingFlags?: Array<"ZERO_SPREAD" | "NEGATIVE_MARGIN" | "BELOW_MIN_SELL_PRICE">;
  sharedBarcodeOwnerSku?: string | null;
  originalBarcodeBeforeRecode?: string | null;
  status: string;
}

export interface RowValidationError {
  rowNumber: number;
  sku: string;
  nameAr: string;
  codes: string[];
  messages: string[];
  raw: Record<string, unknown>;
}

export interface RowValidationWarning {
  rowNumber: number;
  sku: string;
  nameAr: string;
  codes: string[];
  messages: string[];
  proposedMultiplier?: number | null;
  raw?: Record<string, unknown>;
}

export interface ValidationSummary {
  totalRows: number;
  validRows: NormalizedImportRow[];
  invalidRows: RowValidationError[];
  warnings: RowValidationWarning[];
  seenSkus: string[];
  seenBarcodes: string[];
  seenBarcodeOwners?: Record<string, string>;
  detectedMapping: Record<string, CatalogImportField>;
  diffSummary: ImportDiffSummary;
}

/**
 * Splits a combined storage address hint (e.g., "عنوان التخزين": "A / R2 / B04" or "منطقة أ - رف 3 - خانة 12")
 * into structured `whZone`, `zoneLocation`, and `zoneBin` segments.
 */
export function parseStorageAddressHint(raw: unknown): {
  whZone: string | null;
  zoneLocation: string | null;
  zoneBin: string | null;
} {
  const text = normalizeArabicDigits(String(raw ?? "")).trim();
  if (!text) return { whZone: null, zoneLocation: null, zoneBin: null };

  const parts = text
    .split(/\s*(?:→|->|\/|>|\||،|,|;|\s-\s)\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return { whZone: null, zoneLocation: null, zoneBin: null };

  return {
    whZone: parts[0] || null,
    zoneLocation: parts[1] || null,
    zoneBin: parts.length > 2 ? parts.slice(2).join("-") : null,
  };
}

/**
 * Detects compound quantity or pack-size hints (e.g. "2 كرتون + 6 حبة", "كرتون 24 حبة", "شد 12",
 * or fractional opening quantities) to propose an `ItemUnitConversion` multiplier without silently defaulting to 1.
 */
export function detectCompoundUnitHint(params: {
  rawOpeningQty?: unknown;
  packUnitName?: unknown;
  baseUnit?: unknown;
  nameAr?: unknown;
  explicitMultiplierProvided: boolean;
}): {
  proposedMultiplier: number | null;
  proposedPackUnitName: string | null;
  hasCompoundText: boolean;
  hasFractionalQty: boolean;
  sourceHint: string | null;
  parsedCompoundPrimaryQty: number | null;
  parsedCompoundRemainderQty: number | null;
} {
  const openingStr = normalizeArabicDigits(String(params.rawOpeningQty ?? "")).trim();
  const packStr = normalizeArabicDigits(String(params.packUnitName ?? "")).trim();
  const nameStr = normalizeArabicDigits(String(params.nameAr ?? "")).trim();

  // Pattern 1: explicit compound quantity like "2 كرتون + 6 حبة" or "3 كراتين و 4 حبات"
  const compoundMatch = openingStr.match(
    /^(\d+(?:\.\d+)?)\s*([^\d+]+?)\s*(?:\+|\s+و\s+)\s*(\d+(?:\.\d+)?)\s*([^\d]+)?$/
  );
  let hasCompoundText = false;
  let parsedCompoundPrimaryQty: number | null = null;
  let parsedCompoundRemainderQty: number | null = null;
  let inferredPackFromCompound: string | null = null;
  if (compoundMatch) {
    hasCompoundText = true;
    parsedCompoundPrimaryQty = Number(compoundMatch[1]);
    inferredPackFromCompound = compoundMatch[2].trim() || null;
    parsedCompoundRemainderQty = Number(compoundMatch[3]);
  }

  // Pattern 2: pack-size multiplier embedded in packUnitName or nameAr (e.g. "كرتون 24 حبة", "شد 12", "24x500ml", "6×12")
  const combinedLabel = `${packStr} ${nameStr}`.trim();
  let proposedMultiplier: number | null = null;
  let sourceHint: string | null = null;

  const packCountMatch =
    packStr.match(/(?:كرتون|صندوق|شوال|شد|درزن|باكت|عبوة|كيس|carton|box|pack|case)\s*[×xX*]?\s*(\d{1,4})/i) ||
    packStr.match(/(\d{1,4})\s*(?:حبة|قطعة|عبوة|كيس|علبة|قارورة|pcs|pc|units?)/i) ||
    nameStr.match(/(?:كرتون|صندوق|شد|باكت|درزن|carton|pack|box)\s*[×xX*]?\s*(\d{1,4})(?:\s*(?:حبة|قطعة|عبوة|علبة|pcs))?/i) ||
    combinedLabel.match(/\b(\d{1,3})\s*[×xX]\s*\d{1,4}\s*(?:مل|جم|غرام|كجم|لتر|ml|g|gr|kg|l)\b/i);

  if (packCountMatch) {
    const candidate = Number(packCountMatch[1]);
    if (Number.isFinite(candidate) && candidate > 1 && candidate <= 10000) {
      proposedMultiplier = candidate;
      sourceHint = packCountMatch[0].trim();
    }
  } else if (/درزن|dozen/i.test(packStr)) {
    proposedMultiplier = 12;
    sourceHint = packStr;
  }

  const numericOpening = !hasCompoundText && openingStr ? parseNumericCell(openingStr) : NaN;
  const hasFractionalQty =
    Number.isFinite(numericOpening) && numericOpening > 0 && Math.abs(numericOpening - Math.trunc(numericOpening)) > 1e-4;

  const proposedPackUnitName = packStr || inferredPackFromCompound || (hasFractionalQty ? "كرتون / عبوة" : null);
  if (!sourceHint && hasCompoundText) {
    sourceHint = openingStr;
  } else if (!sourceHint && hasFractionalQty && !params.explicitMultiplierProvided) {
    sourceHint = `كمية كسرية (${openingStr})`;
  }

  return {
    proposedMultiplier,
    proposedPackUnitName,
    hasCompoundText,
    hasFractionalQty,
    sourceHint,
    parsedCompoundPrimaryQty,
    parsedCompoundRemainderQty,
  };
}

function parseBoolInput(v: unknown, defaultVal: boolean): boolean {
  if (v === undefined || v === null || String(v).trim() === "") return defaultVal;
  if (typeof v === "boolean") return v;
  const s = normalizeArabicDigits(String(v)).trim().toLowerCase();
  if (["true", "1", "yes", "y", "نعم", "مفعل", "صح"].includes(s)) return true;
  if (["false", "0", "no", "n", "لا", "معطل", "خطأ"].includes(s)) return false;
  return defaultVal;
}

function parseNumericCell(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (v === undefined || v === null) return NaN;
  let cleaned = normalizeArabicDigits(String(v))
    .replace(/[\uFEFF\u200B-\u200F\u202A-\u202E\u2060-\u2069]/g, "")
    .replace(/\u066B/g, ".")
    .replace(/[\u066C،]/g, ",")
    .replace(/(?:بالريال\s*اليمني|ريال\s*يمني|بالريال\s*السعودي|ريال\s*سعودي|بالدولار(?:\s*الأمريكي|\s*الامريكي)?|دولار(?:\s*أمريكي|\s*امريكي)?|بالريال|ريال|يمني|سعودي|ر\.?\s*ي\.?|ر\.?\s*س\.?|yer|sar|usd|eur|gbp|aed|[\s$€£%٪])+/gi, "")
    .trim();
  if (!cleaned) return NaN;

  // Handle decimal vs thousands separators consistently
  if (cleaned.includes(",") && cleaned.includes(".")) {
    const lastComma = cleaned.lastIndexOf(",");
    const lastDot = cleaned.lastIndexOf(".");
    if (lastComma > lastDot) {
      // European style: 1.234,56 -> 1234.56
      cleaned = cleaned.replace(/\./g, "").replace(",", ".");
    } else {
      // Standard style: 1,234.56 -> 1234.56
      cleaned = cleaned.replace(/,/g, "");
    }
  } else if (cleaned.includes(",")) {
    if (/^-?\d{1,3}(,\d{3})+$/.test(cleaned)) {
      cleaned = cleaned.replace(/,/g, "");
    } else if (/^-?\d+,\d{1,4}$/.test(cleaned)) {
      cleaned = cleaned.replace(",", ".");
    } else {
      cleaned = cleaned.replace(/,/g, "");
    }
  }

  return Number(cleaned);
}

function normalizeExpiryDateValue(v: unknown, endOfMonth = true): string | null {
  if (v === undefined || v === null) return null;
  const rawStr = normalizeArabicDigits(String(v)).trim();
  if (!rawStr) return null;
  const flex = parseFlexibleDateToYmd(v, { endOfMonthForMonthOnly: endOfMonth });
  if (flex) return flex;
  return rawStr.slice(0, 10);
}

function normalizeHeaderPhrase(header: string): string {
  return normalizeArabicDigits(String(header ?? ""))
    .replace(/[\uFEFF\u200B-\u200F\u202A-\u202E\u2060-\u2069]/g, "")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .toLowerCase()
    .replace(/[\s_\-/\\:()[\]{}.,،;؛"'`]+/g, " ")
    .trim();
}

function normalizeHeaderToken(header: string): string {
  return normalizeHeaderPhrase(header).replace(/\s+/g, "");
}

function stripHeaderCurrencyPhrase(header: string): string {
  const phrase = normalizeHeaderPhrase(header);
  return phrase
    .replace(
      /(?:^|\s)(?:بالريال\s+اليمني|ريال\s+يمني|بالريال\s+السعودي|ريال\s+سعودي|بالدولار\s+الامريكي|دولار\s+امريكي|بالدولار|دولار|بالريال|ريال|ر\s*ي|ر\s*س|عمله|in\s+yer|in\s+sar|in\s+usd|in\s+eur|yer|sar|usd|eur|gbp|aed|qar|kwd|omr|egp)(?=\s|$)/gi,
      " "
    )
    .replace(/[$€£]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripHeaderCurrencyQualifiers(header: string): string {
  return stripHeaderCurrencyPhrase(header).replace(/\s+/g, "");
}

function findColumnByNormalizedToken(
  token: string,
  usedFields?: Set<CatalogImportField>
): CatalogImportField | undefined {
  if (!token) return undefined;
  const matched = CATALOG_TEMPLATE_COLUMNS.find(
    (col) =>
      (!usedFields || !usedFields.has(col.key)) &&
      (normalizeHeaderToken(col.key) === token ||
        normalizeHeaderToken(col.headerAr) === token ||
        col.aliases.some((a) => normalizeHeaderToken(a) === token))
  );
  if (matched) return matched.key;
  const optMatched = OPTIONAL_EXTRA_COLUMNS.find(
    (col) =>
      (!usedFields || !usedFields.has(col.key)) &&
      (normalizeHeaderToken(col.key) === token ||
        normalizeHeaderToken(col.headerAr) === token ||
        col.aliases.some((a) => normalizeHeaderToken(a) === token))
  );
  return optMatched?.key;
}

export function buildColumnMapping(
  headers: string[],
  customMapping?: Record<string, string>
): Record<string, CatalogImportField> {
  const result: Record<string, CatalogImportField> = {};
  const usedFields = new Set<CatalogImportField>();
  const validFields = new Set<string>([
    ...CATALOG_TEMPLATE_COLUMNS.map((c) => c.key),
    ...OPTIONAL_EXTRA_COLUMNS.map((c) => c.key),
  ]);

  // Pass 1: explicit custom mapping and exact normalized-token matches
  for (const h of headers) {
    const customTarget = customMapping?.[h];
    if (customTarget && validFields.has(customTarget)) {
      const targetField = customTarget as CatalogImportField;
      result[h] = targetField;
      usedFields.add(targetField);
      continue;
    }
    const token = normalizeHeaderToken(h);
    const matched = findColumnByNormalizedToken(token);
    if (matched) {
      result[h] = matched;
      usedFields.add(matched);
    }
  }

  // Pass 2: strip currency qualifiers (e.g. `_ريال_يمني`, `(YER)`, `USD`) and match unclaimed fields
  for (const h of headers) {
    if (result[h]) continue;
    const strippedToken = stripHeaderCurrencyQualifiers(h);
    const matched = findColumnByNormalizedToken(strippedToken, usedFields);
    if (matched) {
      result[h] = matched;
      usedFields.add(matched);
    }
  }

  // Pass 3: guarded semantic price fallback for remaining unmapped price/cost headers
  for (const h of headers) {
    if (result[h]) continue;
    const phrase = stripHeaderCurrencyPhrase(h);
    if (!phrase) continue;
    const hasPriceWord = /(?:سعر|تكلفه|price|cost)/.test(phrase);
    const hasExcludedQualifier = /(?:تفعيل|allow|خصم|discount|عرض|offer|توصيل|شحن|dispatch|shipping|delivery|ضريب|tax|vat)/.test(
      phrase
    );
    if (!hasPriceWord || hasExcludedQualifier) continue;

    if (/(?:جمله|wholesale|bulk)/.test(phrase) && !usedFields.has("bulkUnitPrice")) {
      result[h] = "bulkUnitPrice";
      usedFields.add("bulkUnitPrice");
    } else if (/(?:تجزيه|تجزئة|مفرد|مستهلك|retail|partial)/.test(phrase) && !usedFields.has("partialUnitPrice")) {
      result[h] = "partialUnitPrice";
      usedFields.add("partialUnitPrice");
    } else if (/(?:شراء|تكلفه|مورد|purchase|cost|buy)/.test(phrase) && !usedFields.has("purchasePrice")) {
      result[h] = "purchasePrice";
      usedFields.add("purchasePrice");
    }
  }

  return result;
}

export function generateCatalogImportTemplate(
  format: "xlsx" | "csv" = "xlsx",
  headerLang: "en" | "ar" = "en"
): {
  buffer: Buffer;
  contentType: string;
  fileName: string;
} {
  const useArabicHeaders = headerLang === "ar";
  const headers = CATALOG_TEMPLATE_COLUMNS.map((c) => (useArabicHeaders ? c.headerAr : c.headerEn));
  const sheetRows = SAMPLE_TEMPLATE_ROWS.map((row) => {
    const out: Record<string, unknown> = {};
    for (const col of CATALOG_TEMPLATE_COLUMNS) {
      const headerName = useArabicHeaders ? col.headerAr : col.headerEn;
      out[headerName] = row[col.key] ?? "";
    }
    return out;
  });

  if (format === "csv") {
    const ws = XLSX.utils.json_to_sheet(sheetRows, {
      header: headers,
    });
    const csvBody = XLSX.utils.sheet_to_csv(ws);
    const buffer = Buffer.from(`\uFEFF${csvBody}`, "utf8");
    return {
      buffer,
      contentType: "text/csv; charset=utf-8",
      fileName: useArabicHeaders ? "uas-catalog-import-template-ar.csv" : "uas-catalog-import-template.csv",
    };
  }

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(sheetRows, {
    header: headers,
  });
  XLSX.utils.book_append_sheet(wb, ws, "Catalog_Template");

  const guideRows = [
    ...CATALOG_TEMPLATE_COLUMNS.map((c) => ({
      Column_Key: c.headerEn,
      Arabic_Label: c.headerAr,
      Accepted_Aliases: c.aliases.slice(0, 6).join(" | "),
    })),
    ...OPTIONAL_EXTRA_COLUMNS.map((c) => ({
      Column_Key: c.key,
      Arabic_Label: c.headerAr,
      Accepted_Aliases: c.aliases.slice(0, 6).join(" | "),
    })),
  ];
  const guideWs = XLSX.utils.json_to_sheet(guideRows);
  XLSX.utils.book_append_sheet(wb, guideWs, "Field_Guide_AR");

  const buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
  return {
    buffer,
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    fileName: useArabicHeaders ? "uas-catalog-import-template-ar.xlsx" : "uas-catalog-import-template.xlsx",
  };
}

function isBinaryExcelBuffer(buf: Buffer, fileName?: string): boolean {
  const lower = (fileName || "").trim().toLowerCase();
  if (lower.endsWith(".csv") || lower.endsWith(".tsv") || lower.endsWith(".txt")) {
    return false;
  }
  if (buf.length >= 4) {
    // ZIP (.xlsx / .xlsm) or OLE2 (.xls)
    const isZip = buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
    const isOle2 = buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0;
    if (isZip || isOle2) return true;
  }
  if (lower.endsWith(".xlsx") || lower.endsWith(".xls") || lower.endsWith(".xlsm")) {
    return true;
  }
  return false;
}

function decodeCsvBufferToText(buf: Buffer): string {
  let decoded = "";
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    decoded = new TextDecoder("utf-16le").decode(buf);
  } else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    decoded = new TextDecoder("utf-16be").decode(buf);
  } else {
    decoded = buf.toString("utf8");
    if (decoded.includes("\uFFFD")) {
      decoded = new TextDecoder("windows-1256").decode(buf);
    }
  }
  return decoded.replace(/^\uFEFF/, "");
}

export function parseCatalogImportInput(params: {
  buffer?: Buffer;
  fileName?: string;
  csvText?: string;
  rows?: Array<Record<string, unknown>>;
  columnMapping?: Record<string, string>;
}): {
  rawRows: Array<Record<string, unknown>>;
  detectedMapping: Record<string, CatalogImportField>;
  fileFormat: "XLSX" | "CSV" | "JSON";
} {
  if (Array.isArray(params.rows)) {
    const nonEmptyJsonRows = params.rows.filter((r) =>
      Object.values(r || {}).some((val) => val !== undefined && val !== null && String(val).trim() !== "")
    );
    const headers = Array.from(new Set(nonEmptyJsonRows.flatMap((r) => Object.keys(r || {}))));
    return {
      rawRows: nonEmptyJsonRows,
      detectedMapping: buildColumnMapping(headers, params.columnMapping),
      fileFormat: "JSON",
    };
  }

  let detectedFormat: "XLSX" | "CSV" = "XLSX";
  let wb: XLSX.WorkBook;
  if (params.buffer) {
    if (isBinaryExcelBuffer(params.buffer, params.fileName)) {
      detectedFormat = "XLSX";
      wb = safeReadWorkbook(params.buffer, { maxBytes: 15 * 1024 * 1024, maxRows: 25_000 });
    } else {
      detectedFormat = "CSV";
      const decodedCsv = decodeCsvBufferToText(params.buffer);
      wb = safeReadWorkbook(decodedCsv, { raw: true, maxBytes: 15 * 1024 * 1024, maxRows: 25_000 });
    }
  } else {
    detectedFormat = "CSV";
    wb = safeReadWorkbook((params.csvText || "").replace(/^\uFEFF/, ""), {
      raw: true,
      maxBytes: 15 * 1024 * 1024,
      maxRows: 25_000,
    });
  }
  const firstSheetName = wb.SheetNames[0];
  if (!firstSheetName) {
    return { rawRows: [], detectedMapping: {}, fileFormat: detectedFormat };
  }
  const sheet = wb.Sheets[firstSheetName];
  const matrix = sanitizeSpreadsheetMatrix(
    XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: "",
      raw: true,
    })
  );

  // Scan top 15 rows to locate the true header row (skipping leading blank/title/banner rows and shifted columns)
  let headerRowIdx = 0;
  let bestScore = -1;
  let fallbackHeaderRowIdx = -1;
  const maxScan = Math.min(matrix.length, 15);
  for (let r = 0; r < maxScan; r++) {
    const rowCells = Array.isArray(matrix[r]) ? matrix[r] : [];
    const headerCandidates = rowCells
      .map((cell) => String(cell ?? "").trim())
      .filter(Boolean);
    if (headerCandidates.length === 0) continue;
    if (fallbackHeaderRowIdx === -1 && headerCandidates.length >= 2) {
      fallbackHeaderRowIdx = r;
    }
    const matchedCount = Object.keys(buildColumnMapping(headerCandidates, params.columnMapping)).length;
    if (matchedCount > bestScore) {
      bestScore = matchedCount;
      headerRowIdx = r;
    }
  }
  if (bestScore <= 0 && fallbackHeaderRowIdx >= 0) {
    headerRowIdx = fallbackHeaderRowIdx;
  }

  const headerCells = Array.isArray(matrix[headerRowIdx]) ? matrix[headerRowIdx] : [];
  const activeCols: Array<{ colIndex: number; key: string }> = [];
  for (let c = 0; c < headerCells.length; c++) {
    const headerText = String(headerCells[c] ?? "").trim();
    if (!headerText) continue;
    activeCols.push({ colIndex: c, key: headerText });
  }

  const rawRows: Array<Record<string, unknown>> = [];
  for (let r = headerRowIdx + 1; r < matrix.length; r++) {
    const rowCells = Array.isArray(matrix[r]) ? matrix[r] : [];
    const rowObj: Record<string, unknown> = {};
    let hasValue = false;
    for (const col of activeCols) {
      const val = col.colIndex < rowCells.length ? rowCells[col.colIndex] : "";
      rowObj[col.key] = val;
      if (val !== undefined && val !== null && String(val).trim() !== "") {
        hasValue = true;
      }
    }
    if (hasValue) {
      rawRows.push(rowObj);
    }
  }

  const headers = activeCols.map((c) => c.key);
  return {
    rawRows,
    detectedMapping: buildColumnMapping(headers, params.columnMapping),
    fileFormat: detectedFormat,
  };
}

const ALL_KNOWN_FIELDS = new Set<string>([
  ...CATALOG_TEMPLATE_COLUMNS.map((c) => c.key),
  ...OPTIONAL_EXTRA_COLUMNS.map((c) => c.key),
]);

function mapRawRow(
  raw: Record<string, unknown>,
  mapping: Record<string, CatalogImportField>
): Record<string, unknown> {
  const mapped: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    const field = mapping[k] || (ALL_KNOWN_FIELDS.has(k) ? (k as CatalogImportField) : undefined);
    if (field) {
      mapped[field] = v;
    }
  }
  return mapped;
}

const DISALLOWED_IMAGE_EXTENSIONS = new Set([
  "mp4",
  "webm",
  "mov",
  "avi",
  "mkv",
  "exe",
  "bat",
  "sh",
  "html",
  "htm",
  "svg",
  "js",
  "mjs",
  "pdf",
  "zip",
  "rar",
]);

const ALLOWED_VIDEO_EXTENSIONS = new Set(["mp4", "webm"]);

function extractUrlExtension(urlStr: string): string | null {
  const clean = urlStr.split("?")[0].split("#")[0];
  const lastSegment = clean.split("/").pop() || "";
  const match = /\.([a-zA-Z0-9]{1,8})$/.exec(lastSegment);
  return match ? match[1].toLowerCase() : null;
}

function validateSafeMediaUrlSyntax(rawUrl: string): {
  ok: true;
  url: string;
} | {
  ok: false;
  reason: "TOO_LONG" | "UNSAFE_OR_MALFORMED";
} {
  const trimmed = rawUrl.trim();
  if (trimmed.length > 600) {
    return { ok: false, reason: "TOO_LONG" };
  }
  const safe = isSafeItemMediaUrl(trimmed);
  if (!safe) {
    return { ok: false, reason: "UNSAFE_OR_MALFORMED" };
  }
  if (/^https?:\/\//i.test(safe)) {
    try {
      const parsed = new URL(safe);
      if (!parsed.hostname || (!parsed.hostname.includes(".") && parsed.hostname !== "localhost")) {
        return { ok: false, reason: "UNSAFE_OR_MALFORMED" };
      }
    } catch {
      return { ok: false, reason: "UNSAFE_OR_MALFORMED" };
    }
  }
  return { ok: true, url: safe };
}

function validateImageUrlCell(raw: unknown): {
  url: string | null;
  codes: string[];
  messages: string[];
} {
  if (raw === undefined || raw === null) return { url: null, codes: [], messages: [] };
  const trimmed = String(raw).trim();
  if (!trimmed) return { url: null, codes: [], messages: [] };

  const checked = validateSafeMediaUrlSyntax(trimmed);
  if (!checked.ok) {
    return {
      url: null,
      codes: ["INVALID_IMAGE_URL"],
      messages: [
        checked.reason === "TOO_LONG"
          ? "رابط الصورة الرئيسية يتجاوز الحد الأقصى المسموح (600 حرف)"
          : "رابط الصورة الرئيسية (imageUrl) غير صالح — يُسمح فقط بروابط http/https أو مسارات النظام الآمنة",
      ],
    };
  }
  const ext = extractUrlExtension(checked.url);
  if (ext && DISALLOWED_IMAGE_EXTENSIONS.has(ext)) {
    return {
      url: null,
      codes: ["INVALID_IMAGE_URL"],
      messages: [`امتداد رابط الصورة الرئيسية (.${ext}) غير مدعوم — يُسمح بصور PNG/JPG/WEBP/GIF فقط`],
    };
  }
  return { url: checked.url, codes: [], messages: [] };
}

function validateGalleryUrlsCell(
  raw: unknown,
  primaryImageUrl: string | null
): {
  entries: ItemMediaEntry[];
  codes: string[];
  messages: string[];
} {
  if (raw === undefined || raw === null) return { entries: [], codes: [], messages: [] };

  const rawTokens: string[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string" && item.trim()) {
        rawTokens.push(item.trim());
      } else if (item && typeof item === "object" && typeof (item as Record<string, unknown>).url === "string") {
        const u = String((item as Record<string, unknown>).url).trim();
        if (u) rawTokens.push(u);
      } else if (item !== null && item !== undefined && String(item).trim()) {
        rawTokens.push(String(item).trim());
      }
    }
  } else {
    const str = String(raw).trim();
    if (!str) return { entries: [], codes: [], messages: [] };
    if (str.startsWith("[")) {
      try {
        const parsed = JSON.parse(str);
        if (!Array.isArray(parsed)) {
          return {
            entries: [],
            codes: ["INVALID_GALLERY_URLS_SYNTAX"],
            messages: ["صيغة gallery_urls غير صالحة (المتوقع مصفوفة JSON أو روابط مفصولة بفاصلة أو |)"],
          };
        }
        for (const item of parsed) {
          if (typeof item === "string" && item.trim()) {
            rawTokens.push(item.trim());
          } else if (item && typeof item === "object" && typeof (item as Record<string, unknown>).url === "string") {
            const u = String((item as Record<string, unknown>).url).trim();
            if (u) rawTokens.push(u);
          } else {
            return {
              entries: [],
              codes: ["INVALID_GALLERY_URLS_SYNTAX"],
              messages: ["أحد عناصر JSON داخل gallery_urls لا يحتوي على رابط صالح"],
            };
          }
        }
      } catch {
        return {
          entries: [],
          codes: ["INVALID_GALLERY_URLS_SYNTAX"],
          messages: ["صيغة JSON في عمود gallery_urls غير صحيحة"],
        };
      }
    } else {
      for (const tok of str.split(/[|,\n;]+/)) {
        const clean = tok.trim();
        if (clean) rawTokens.push(clean);
      }
    }
  }

  if (rawTokens.length === 0) return { entries: [], codes: [], messages: [] };

  const codes: string[] = [];
  const messages: string[] = [];
  const validUniqueUrls: string[] = [];
  const seen = new Set<string>();
  const invalidExamples: string[] = [];

  for (const token of rawTokens) {
    const checked = validateSafeMediaUrlSyntax(token);
    if (!checked.ok) {
      invalidExamples.push(token.slice(0, 60));
      continue;
    }
    const ext = extractUrlExtension(checked.url);
    if (ext && DISALLOWED_IMAGE_EXTENSIONS.has(ext)) {
      invalidExamples.push(token.slice(0, 60));
      continue;
    }
    if (!seen.has(checked.url)) {
      seen.add(checked.url);
      validUniqueUrls.push(checked.url);
    }
  }

  if (invalidExamples.length > 0) {
    codes.push("INVALID_GALLERY_URL");
    messages.push(
      `يوجد ${invalidExamples.length} رابط صورة غير صالح في gallery_urls (مثال: ${invalidExamples[0]})`
    );
  }

  const combinedCount =
    primaryImageUrl && !seen.has(primaryImageUrl)
      ? validUniqueUrls.length + 1
      : validUniqueUrls.length;
  if (validUniqueUrls.length > MAX_ITEM_GALLERY_IMAGES || combinedCount > MAX_ITEM_GALLERY_IMAGES) {
    codes.push("GALLERY_URL_LIMIT_EXCEEDED");
    messages.push(
      `تجاوز الحد الأقصى لصور المعرض في gallery_urls (الحد الأقصى ${MAX_ITEM_GALLERY_IMAGES} صور لكل صنف، الموجود ${Math.max(validUniqueUrls.length, combinedCount)})`
    );
  }

  return {
    entries: buildGalleryFromUrls(validUniqueUrls),
    codes,
    messages,
  };
}

function validateShortVideoUrlCell(raw: unknown): {
  url: string | null;
  codes: string[];
  messages: string[];
} {
  if (raw === undefined || raw === null) return { url: null, codes: [], messages: [] };
  const str = String(raw).trim();
  if (!str) return { url: null, codes: [], messages: [] };

  const tokens = str
    .split(/[|,\n;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (tokens.length > 1) {
    return {
      url: null,
      codes: ["SHORT_VIDEO_LIMIT_EXCEEDED"],
      messages: [`يُسمح برابط فيديو قصير واحد فقط لكل صنف في short_video_url (الموجود ${tokens.length})`],
    };
  }

  const token = tokens[0];
  const checked = validateSafeMediaUrlSyntax(token);
  if (!checked.ok) {
    return {
      url: null,
      codes: ["INVALID_SHORT_VIDEO_URL"],
      messages: [
        checked.reason === "TOO_LONG"
          ? "رابط short_video_url يتجاوز الحد الأقصى المسموح (600 حرف)"
          : "رابط الفيديو القصير (short_video_url) غير صالح — يُسمح فقط بروابط http/https أو مسارات النظام الآمنة",
      ],
    };
  }

  // Opaque system media endpoints (/api/v1/media/...) are allowed without a file extension
  if (!checked.url.startsWith("/api/v1/media/")) {
    const ext = extractUrlExtension(checked.url);
    if (!ext || !ALLOWED_VIDEO_EXTENSIONS.has(ext)) {
      return {
        url: null,
        codes: ["UNSUPPORTED_SHORT_VIDEO_FORMAT"],
        messages: [
          "رابط short_video_url يجب أن يشير إلى ملف فيديو بصيغة MP4 أو WebM فقط (≤ 15 ثانية)",
        ],
      };
    }
  }

  return { url: checked.url, codes: [], messages: [] };
}

export function createEmptyDiffSummary(): ImportDiffSummary {
  return {
    createCount: 0,
    updateCount: 0,
    conflictCount: 0,
    duplicateSkuInFileCount: 0,
    duplicateSkuDbCount: 0,
    duplicateBarcodeCount: 0,
    mediaValidationErrorCount: 0,
    otherInvalidCount: 0,
    reactivateCount: 0,
    unchangedUpdateCount: 0,
  };
}

export function mergeDiffSummaries(a: Partial<ImportDiffSummary>, b: Partial<ImportDiffSummary>): ImportDiffSummary {
  return {
    createCount: (a.createCount || 0) + (b.createCount || 0),
    updateCount: (a.updateCount || 0) + (b.updateCount || 0),
    conflictCount: (a.conflictCount || 0) + (b.conflictCount || 0),
    duplicateSkuInFileCount: (a.duplicateSkuInFileCount || 0) + (b.duplicateSkuInFileCount || 0),
    duplicateSkuDbCount: (a.duplicateSkuDbCount || 0) + (b.duplicateSkuDbCount || 0),
    duplicateBarcodeCount: (a.duplicateBarcodeCount || 0) + (b.duplicateBarcodeCount || 0),
    mediaValidationErrorCount: (a.mediaValidationErrorCount || 0) + (b.mediaValidationErrorCount || 0),
    otherInvalidCount: (a.otherInvalidCount || 0) + (b.otherInvalidCount || 0),
    reactivateCount: (a.reactivateCount || 0) + (b.reactivateCount || 0),
    unchangedUpdateCount: (a.unchangedUpdateCount || 0) + (b.unchangedUpdateCount || 0),
  };
}

const CONFLICT_ERROR_CODES = new Set([
  "DUPLICATE_SKU_IN_FILE",
  "DUPLICATE_SKU_DB",
  "DUPLICATE_BARCODE_IN_FILE",
  "DUPLICATE_BARCODE_DB",
]);

const MEDIA_ERROR_CODES = new Set([
  "INVALID_IMAGE_URL",
  "INVALID_GALLERY_URL",
  "INVALID_GALLERY_URLS_SYNTAX",
  "GALLERY_URL_LIMIT_EXCEEDED",
  "INVALID_SHORT_VIDEO_URL",
  "SHORT_VIDEO_LIMIT_EXCEEDED",
  "UNSUPPORTED_SHORT_VIDEO_FORMAT",
]);

export async function validateCatalogImportRows(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    rawRows: Array<Record<string, unknown>>;
    detectedMapping: Record<string, CatalogImportField>;
    duplicatePolicy?: "UPDATE" | "REJECT";
    barcodePolicy?: BarcodeDuplicatePolicy;
    priorSeenSkus?: Iterable<string>;
    priorSeenBarcodes?: Iterable<string>;
    priorSeenBarcodeOwners?: Record<string, string>;
    rowOffset?: number;
  }
): Promise<ValidationSummary> {
  const duplicatePolicy = params.duplicatePolicy || "UPDATE";
  const barcodePolicy = normalizeBarcodeDuplicatePolicy(params.barcodePolicy);
  const rowOffset = Math.max(0, Math.floor(params.rowOffset || 0));
  const [existingItems, existingConvs] = await Promise.all([
    tx.inventoryItem.findMany({
      where: { tenantSlug: params.tenantSlug },
      select: {
        id: true,
        sku: true,
        barcode: true,
        nameAr: true,
        nameEn: true,
        brand: true,
        wholesalePrice: true,
        retailPrice: true,
        purchasePrice: true,
        minOrderQty: true,
        minStockAlert: true,
        status: true,
        isActive: true,
        archivedAt: true,
        imageUrl: true,
        mediaGalleryJson: true,
        shortVideoUrl: true,
      },
    }),
    tx.itemUnitConversion?.findMany
      ? tx.itemUnitConversion.findMany({
          where: { item: { tenantSlug: params.tenantSlug }, barcode: { not: null } },
          select: { barcode: true, item: { select: { sku: true } } },
        })
      : Promise.resolve([]),
  ]);

  const existingBySku = new Map<string, (typeof existingItems)[number]>();
  const dbBarcodes = new Map<string, string>();
  for (const i of existingItems) {
    const normSku = normalizeCatalogSku(i.sku);
    if (normSku) existingBySku.set(normSku, i);
    const normB = normalizeCatalogBarcode(i.barcode);
    if (normB) dbBarcodes.set(normB, normSku);
  }
  for (const c of existingConvs) {
    const normB = normalizeCatalogBarcode(c.barcode);
    if (normB && !dbBarcodes.has(normB)) dbBarcodes.set(normB, normalizeCatalogSku(c.item.sku));
  }

  const priorSkus = new Set<string>();
  if (params.priorSeenSkus) {
    for (const s of params.priorSeenSkus) {
      const n = normalizeCatalogSku(s);
      if (n) priorSkus.add(n);
    }
  }
  const priorBarcodes = new Set<string>();
  const priorBarcodeOwners = new Map<string, string>();
  if (params.priorSeenBarcodes) {
    for (const b of params.priorSeenBarcodes) {
      const n = normalizeCatalogBarcode(b);
      if (n) priorBarcodes.add(n);
    }
  }
  if (params.priorSeenBarcodeOwners) {
    for (const [b, owner] of Object.entries(params.priorSeenBarcodeOwners)) {
      const nb = normalizeCatalogBarcode(b);
      const no = normalizeCatalogSku(owner);
      if (nb) {
        priorBarcodes.add(nb);
        if (no) priorBarcodeOwners.set(nb, no);
      }
    }
  }

  const seenFileSkus = new Set<string>();
  const seenFileBarcodes = new Set<string>();
  const seenFileBarcodeOwners = new Map<string, string>();
  const validRows: NormalizedImportRow[] = [];
  const invalidRows: RowValidationError[] = [];
  const warnings: RowValidationWarning[] = [];
  const diffSummary = createEmptyDiffSummary();

  const mappedFields = new Set<CatalogImportField>(Object.values(params.detectedMapping || {}));
  const hasMappedOrDirectField = (field: CatalogImportField, raw: Record<string, unknown>) =>
    mappedFields.has(field) || Object.prototype.hasOwnProperty.call(raw, field);

  for (let i = 0; i < params.rawRows.length; i++) {
    const rowNumber = rowOffset + i + 2; // Excel row index (header = 1)
    const raw = params.rawRows[i] || {};
    const m = mapRawRow(raw, params.detectedMapping);

    const codes: string[] = [];
    const messages: string[] = [];
    const warnCodes: string[] = [];
    const warnMessages: string[] = [];

    const sku = normalizeCatalogSku(m.sku ?? "");
    const barcodeRaw =
      typeof m.barcode === "number" && Number.isFinite(m.barcode)
        ? Math.trunc(m.barcode).toString()
        : m.barcode
          ? String(m.barcode)
          : "";
    let barcode = normalizeCatalogBarcode(barcodeRaw);
    let originalBarcodeBeforeRecode: string | null = null;
    const nameAr = String(m.nameAr ?? "").trim();
    const nameEn = String(m.nameEn ?? nameAr).trim();

    if (!sku) {
      codes.push("MISSING_SKU");
      messages.push("رمز الصنف (SKU) مطلوب");
    } else {
      if (priorSkus.has(sku)) {
        codes.push("DUPLICATE_SKU_ACROSS_CHUNKS");
        messages.push(`تكرار رمز الصنف عبر دفعات الملف (${sku})`);
      } else if (seenFileSkus.has(sku)) {
        codes.push("DUPLICATE_SKU_IN_FILE");
        messages.push(`تكرار رمز الصنف داخل الملف (${sku})`);
      } else if (duplicatePolicy === "REJECT" && existingBySku.has(sku)) {
        codes.push("DUPLICATE_SKU_DB");
        messages.push(`رمز الصنف موجود مسبقاً في قاعدة البيانات (${sku})`);
      }
      seenFileSkus.add(sku);
    }

    let sharedBarcodeOwnerSku: string | null = null;
    if (barcode) {
      const priorOwner = priorBarcodeOwners.get(barcode) || null;
      const fileOwner = seenFileBarcodeOwners.get(barcode) || null;
      const dbOwner = dbBarcodes.get(barcode) || null;

      let collisionSource: "ACROSS_CHUNKS" | "IN_FILE" | "DB" | null = null;
      let ownerSku: string | null = null;

      if (priorBarcodes.has(barcode)) {
        collisionSource = "ACROSS_CHUNKS";
        ownerSku = priorOwner;
      } else if (seenFileBarcodes.has(barcode)) {
        collisionSource = "IN_FILE";
        ownerSku = fileOwner;
      } else if (dbOwner && dbOwner !== sku) {
        collisionSource = "DB";
        ownerSku = dbOwner;
      }

      if (collisionSource) {
        const variantMatch = Boolean(ownerSku && isVariantSkuOf(sku, ownerSku));
        if (barcodePolicy === "AUTO_RECODE_DUPLICATES") {
          const origCode = barcode;
          let recoded: string | null = null;
          for (let attempt = 0; attempt < 32; attempt++) {
            const candidate = generateBarcodeValue({
              symbology: "EAN13",
              prefix: "290",
              tenantSlug: params.tenantSlug,
              sku: sku || `ROW-${rowNumber}`,
              seed: `${params.tenantSlug}|${sku}|${origCode}|${rowNumber}|${attempt}`,
            });
            if (
              !dbBarcodes.has(candidate) &&
              !priorBarcodes.has(candidate) &&
              !seenFileBarcodes.has(candidate)
            ) {
              recoded = candidate;
              break;
            }
          }
          if (recoded) {
            originalBarcodeBeforeRecode = origCode;
            sharedBarcodeOwnerSku = ownerSku;
            barcode = recoded;
            warnCodes.push("AUTO_RECODED_DUPLICATE_BARCODE");
            warnMessages.push(
              `إعادة ترميز تلقائية: الباركود المكرر (${origCode}${ownerSku ? ` — الأصل: ${ownerSku}` : ""}) استُبدل بباركود فريد (${recoded}) وحُفظ القديم كباركود بديل (RECODED)`
            );
          } else {
            codes.push("DUPLICATE_BARCODE_IN_FILE");
            messages.push(`تعذر توليد باركود بديل فريد للباركود المكرر (${origCode})`);
          }
        } else if (barcodePolicy === "ALLOW_PACK_VARIANT_BARCODE") {
          sharedBarcodeOwnerSku = ownerSku;
          warnCodes.push("SHARED_PACK_BARCODE");
          warnMessages.push(
            `مشاركة الباركود (${barcode}) بين وحدات/عبوات متعددة${ownerSku ? ` (الأصل: ${ownerSku})` : ""} — مسموح حسب السياسة`
          );
        } else if (barcodePolicy === "WARN_ON_VARIANT_BARCODE" && variantMatch) {
          sharedBarcodeOwnerSku = ownerSku;
          warnCodes.push("SHARED_VARIANT_BARCODE");
          warnMessages.push(
            `تحذير: الصنف الفرعي (${sku}) يشارك باركود الصنف الأساسي (${ownerSku}: ${barcode})`
          );
        } else if (collisionSource === "ACROSS_CHUNKS") {
          codes.push("DUPLICATE_BARCODE_ACROSS_CHUNKS");
          messages.push(`تكرار الباركود عبر دفعات الملف (${barcode})`);
        } else if (collisionSource === "IN_FILE") {
          codes.push("DUPLICATE_BARCODE_IN_FILE");
          messages.push(`تكرار الباركود داخل الملف (${barcode})`);
        } else {
          codes.push("DUPLICATE_BARCODE_DB");
          messages.push(`الباركود مرتبط مسبقاً بصنف آخر (${ownerSku})`);
        }
      }
      seenFileBarcodes.add(barcode);
      if (sku && !seenFileBarcodeOwners.has(barcode)) {
        seenFileBarcodeOwners.set(barcode, sku);
      }
    }

    if (!nameAr) {
      codes.push("MISSING_NAME_AR");
      messages.push("اسم الصنف بالعربية مطلوب");
    }

    const explicitMultiplierProvided =
      m.multiplierToBase !== "" && m.multiplierToBase !== undefined && m.multiplierToBase !== null;
    const compoundHint = detectCompoundUnitHint({
      rawOpeningQty: m.openingQtyBase,
      packUnitName: m.packUnitName,
      baseUnit: m.baseUnit,
      nameAr,
      explicitMultiplierProvided,
    });

    let multRaw = explicitMultiplierProvided ? parseNumericCell(m.multiplierToBase) : 1;
    let proposedUnitConversion: NormalizedImportRow["proposedUnitConversion"] = null;
    if (!explicitMultiplierProvided) {
      if (compoundHint.proposedMultiplier && compoundHint.proposedMultiplier > 1) {
        multRaw = compoundHint.proposedMultiplier;
        proposedUnitConversion = {
          packUnitName: compoundHint.proposedPackUnitName || "كرتون",
          multiplierToBase: compoundHint.proposedMultiplier,
          sourceHint: compoundHint.sourceHint || "",
          requiresConfirmation: true,
        };
        warnCodes.push("PROPOSED_UOM_MULTIPLIER");
        warnMessages.push(
          `تم استنتاج معامل تحويل مقترح (${compoundHint.proposedMultiplier}) من "${compoundHint.sourceHint}" بدلاً من الافتراضي 1`
        );
      } else if (compoundHint.hasCompoundText || compoundHint.hasFractionalQty) {
        proposedUnitConversion = {
          packUnitName: compoundHint.proposedPackUnitName || "كرتون",
          multiplierToBase: null,
          sourceHint: compoundHint.sourceHint || "",
          requiresConfirmation: true,
        };
        warnCodes.push("COMPOUND_QTY_MULTIPLIER_REQUIRED");
        warnMessages.push(
          `رُصدت كمية مركبة/كسرية (${compoundHint.sourceHint}) بدون معامل تحويل صريح (multiplierToBase) — يرجى تحديد شد التعبئة قبل الاعتماد النهائي`
        );
      }
    }
    if (!Number.isFinite(multRaw) || multRaw <= 0) {
      codes.push("INVALID_MULTIPLIER");
      messages.push("معامل التحويل إلى الوحدة الأساسية يجب أن يكون أكبر من الصفر");
    }

    const hasAllowBulkCol = hasMappedOrDirectField("allowBulk", raw);
    const hasAllowPartialCol = hasMappedOrDirectField("allowPartial", raw);
    const hasBulkPriceCol = hasMappedOrDirectField("bulkUnitPrice", raw);
    const hasPartialPriceCol = hasMappedOrDirectField("partialUnitPrice", raw);

    let allowBulk = parseBoolInput(m.allowBulk, true);
    let allowPartial = parseBoolInput(m.allowPartial, true);

    let bulkPriceNum =
      m.bulkUnitPrice !== "" && m.bulkUnitPrice !== undefined && m.bulkUnitPrice !== null
        ? parseNumericCell(m.bulkUnitPrice)
        : null;
    let partialPriceNum =
      m.partialUnitPrice !== "" && m.partialUnitPrice !== undefined && m.partialUnitPrice !== null
        ? parseNumericCell(m.partialUnitPrice)
        : null;
    const genericSellPriceNum =
      m.sellPrice !== "" && m.sellPrice !== undefined && m.sellPrice !== null
        ? parseNumericCell(m.sellPrice)
        : null;

    if (
      bulkPriceNum === null &&
      !hasBulkPriceCol &&
      genericSellPriceNum !== null &&
      Number.isFinite(genericSellPriceNum) &&
      genericSellPriceNum > 0
    ) {
      bulkPriceNum = genericSellPriceNum;
    }
    if (
      partialPriceNum === null &&
      !hasPartialPriceCol &&
      genericSellPriceNum !== null &&
      Number.isFinite(genericSellPriceNum) &&
      genericSellPriceNum > 0
    ) {
      partialPriceNum = genericSellPriceNum;
    }

    if (!hasAllowPartialCol && !hasPartialPriceCol && bulkPriceNum !== null && Number.isFinite(bulkPriceNum) && bulkPriceNum > 0 && partialPriceNum === null) {
      allowPartial = false;
    }
    if (!hasAllowBulkCol && !hasBulkPriceCol && partialPriceNum !== null && Number.isFinite(partialPriceNum) && partialPriceNum > 0 && bulkPriceNum === null) {
      allowBulk = false;
    }

    if (!allowBulk && !allowPartial) {
      codes.push("NO_SALE_MODE_ENABLED");
      messages.push("يجب تفعيل البيع بالجملة أو التجزئة على الأقل");
    }

    if (allowBulk && (bulkPriceNum === null || !Number.isFinite(bulkPriceNum) || bulkPriceNum <= 0)) {
      codes.push("INVALID_BULK_PRICE");
      messages.push("سعر الجملة يجب أن يكون أكبر من الصفر عند تفعيل البيع بالجملة");
    }
    if (allowPartial && (partialPriceNum === null || !Number.isFinite(partialPriceNum) || partialPriceNum <= 0)) {
      codes.push("INVALID_PARTIAL_PRICE");
      messages.push("سعر التجزئة يجب أن يكون أكبر من الصفر عند تفعيل التجزئة");
    }

    const minOrderQty = m.minOrderQty !== "" && m.minOrderQty !== undefined ? parseNumericCell(m.minOrderQty) : 1;
    const stepQty = m.stepQty !== "" && m.stepQty !== undefined ? parseNumericCell(m.stepQty) : 1;
    const minStockAlert = m.minStockAlert !== "" && m.minStockAlert !== undefined ? parseNumericCell(m.minStockAlert) : 0;
    const openingQtyBase = compoundHint.hasCompoundText
      ? round4Decimal(
          (compoundHint.parsedCompoundPrimaryQty ?? 0) * (Number.isFinite(multRaw) && multRaw > 0 ? multRaw : 1) +
            (compoundHint.parsedCompoundRemainderQty ?? 0)
        )
      : m.openingQtyBase !== "" && m.openingQtyBase !== undefined
        ? parseNumericCell(m.openingQtyBase)
        : 0;
    const purchasePrice = m.purchasePrice !== "" && m.purchasePrice !== undefined ? parseNumericCell(m.purchasePrice) : 0;
    const minSellPrice = m.minSellPrice !== "" && m.minSellPrice !== undefined ? parseNumericCell(m.minSellPrice) : 0;
    const dispatchCost = m.dispatchCost !== "" && m.dispatchCost !== undefined ? parseNumericCell(m.dispatchCost) : 0;
    const taxRate = m.taxRate !== "" && m.taxRate !== undefined ? parseNumericCell(m.taxRate) : 0;
    const offerDiscountPct = m.offerDiscountPct !== "" && m.offerDiscountPct !== undefined ? parseNumericCell(m.offerDiscountPct) : 0;

    if (!Number.isFinite(minOrderQty) || minOrderQty <= 0) {
      codes.push("INVALID_MIN_ORDER_QTY");
      messages.push("الحد الأدنى للطلب يجب أن يكون > 0");
    }
    if (!Number.isFinite(stepQty) || stepQty <= 0) {
      codes.push("INVALID_STEP_QTY");
      messages.push("خطوة الطلب يجب أن تكون > 0");
    }
    if (!Number.isFinite(openingQtyBase) || openingQtyBase < 0) {
      codes.push("INVALID_OPENING_QTY");
      messages.push("الرصيد الافتتاحي يجب أن يكون >= 0");
    }

    const expiryDate = normalizeExpiryDateValue(m.expiryDate, true);
    if (expiryDate && !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
      codes.push("INVALID_EXPIRY_DATE");
      messages.push("صيغة تاريخ الانتهاء غير صحيحة (المطلوب YYYY-MM-DD)");
    }
    const productionDateRaw = normalizeExpiryDateValue(m.productionDate, false);
    const productionDate = productionDateRaw && /^\d{4}-\d{2}-\d{2}$/.test(productionDateRaw) ? productionDateRaw : null;
    const batchCodes = parseBatchCodesList(m.batchCode ? String(m.batchCode) : null);

    // Media URL syntax & limit validation (imageUrl, gallery_urls <= 8, short_video_url <= 1 & mp4/webm)
    const imageCheck = validateImageUrlCell(m.imageUrl);
    codes.push(...imageCheck.codes);
    messages.push(...imageCheck.messages);

    const galleryCheck = validateGalleryUrlsCell(m.galleryUrls, imageCheck.url);
    codes.push(...galleryCheck.codes);
    messages.push(...galleryCheck.messages);

    const videoCheck = validateShortVideoUrlCell(m.shortVideoUrl);
    codes.push(...videoCheck.codes);
    messages.push(...videoCheck.messages);

    if (codes.length > 0) {
      if (codes.some((c) => CONFLICT_ERROR_CODES.has(c))) diffSummary.conflictCount += 1;
      if (codes.includes("DUPLICATE_SKU_IN_FILE")) diffSummary.duplicateSkuInFileCount += 1;
      if (codes.includes("DUPLICATE_SKU_DB")) diffSummary.duplicateSkuDbCount += 1;
      if (codes.includes("DUPLICATE_BARCODE_IN_FILE") || codes.includes("DUPLICATE_BARCODE_DB")) {
        diffSummary.duplicateBarcodeCount += 1;
      }
      if (codes.some((c) => MEDIA_ERROR_CODES.has(c))) diffSummary.mediaValidationErrorCount += 1;
      if (!codes.some((c) => CONFLICT_ERROR_CODES.has(c) || MEDIA_ERROR_CODES.has(c))) {
        diffSummary.otherInvalidCount += 1;
      }

      invalidRows.push({
        rowNumber,
        sku,
        nameAr,
        codes,
        messages,
        raw,
      });
      continue;
    }

    const storageParsed = parseStorageAddressHint(m.storageAddress);
    const resolvedWhZone = (m.whZone ? String(m.whZone).trim() : "") || storageParsed.whZone;
    const resolvedZoneLocation = (m.zoneLocation ? String(m.zoneLocation).trim() : "") || storageParsed.zoneLocation;
    const resolvedZoneBin = (m.zoneBin ? String(m.zoneBin).trim() : "") || storageParsed.zoneBin;

    const cleanPurchase = Math.max(0, round2Decimal(Number.isFinite(purchasePrice) ? purchasePrice : 0));
    const cleanMinSell = Math.max(0, round2Decimal(Number.isFinite(minSellPrice) ? minSellPrice : 0));
    const cleanBulk = bulkPriceNum !== null ? round2Decimal(bulkPriceNum) : null;
    const cleanPartial = partialPriceNum !== null ? round2Decimal(partialPriceNum) : null;
    const wholesaleBaseEq =
      cleanBulk !== null && multRaw > 0 ? round2Decimal(cleanBulk / multRaw) : cleanPartial;

    const pricingFlags: Array<"ZERO_SPREAD" | "NEGATIVE_MARGIN" | "BELOW_MIN_SELL_PRICE"> = [];
    if (cleanPurchase > 0) {
      const compareTargets = [
        ...(allowBulk && wholesaleBaseEq !== null ? [{ label: "الجملة", price: wholesaleBaseEq }] : []),
        ...(allowPartial && cleanPartial !== null ? [{ label: "التجزئة", price: cleanPartial }] : []),
      ];
      for (const t of compareTargets) {
        if (Math.abs(t.price - cleanPurchase) <= 0.005) {
          if (!pricingFlags.includes("ZERO_SPREAD")) pricingFlags.push("ZERO_SPREAD");
          warnCodes.push("ZERO_SPREAD_PRICING");
          warnMessages.push(`هامش ربح صفري (${t.label} = التكلفة ${cleanPurchase}) للصنف ${sku}`);
        } else if (t.price < cleanPurchase - 0.005) {
          if (!pricingFlags.includes("NEGATIVE_MARGIN")) pricingFlags.push("NEGATIVE_MARGIN");
          warnCodes.push("NEGATIVE_MARGIN_PRICING");
          warnMessages.push(`سعر ${t.label} (${t.price}) أقل من التكلفة (${cleanPurchase}) للصنف ${sku}`);
        }
      }
    }
    if (cleanMinSell > 0) {
      const floorTargets = [
        ...(allowBulk && wholesaleBaseEq !== null ? [{ label: "الجملة الأساسي", price: wholesaleBaseEq }] : []),
        ...(allowPartial && cleanPartial !== null ? [{ label: "التجزئة", price: cleanPartial }] : []),
        ...(allowBulk && cleanBulk !== null && multRaw > 1
          ? [{ label: "الجملة للعبوة", price: round2Decimal(cleanBulk / multRaw) }]
          : []),
      ];
      for (const t of floorTargets) {
        if (t.price < cleanMinSell - 0.005) {
          if (!pricingFlags.includes("BELOW_MIN_SELL_PRICE")) {
            pricingFlags.push("BELOW_MIN_SELL_PRICE");
          }
          warnCodes.push("BELOW_MIN_SELL_PRICE");
          warnMessages.push(
            `سعر ${t.label} (${t.price}) أقل من الحد الأدنى لسعر البيع (${cleanMinSell}) للصنف ${sku}`
          );
        }
      }
    }

    if (warnCodes.length > 0) {
      warnings.push({
        rowNumber,
        sku,
        nameAr,
        codes: Array.from(new Set(warnCodes)),
        messages: warnMessages,
        proposedMultiplier: proposedUnitConversion?.multiplierToBase ?? null,
        raw,
      });
    }

    const rawStatus = m.status ? String(m.status).trim().toUpperCase() : "ACTIVE";
    const resolvedStatus = rawStatus || "ACTIVE";
    const normMult = round4Decimal(multRaw);
    const normBulkPrice = bulkPriceNum !== null ? round2Decimal(bulkPriceNum) : null;
    const normPartialPrice = partialPriceNum !== null ? round2Decimal(partialPriceNum) : null;
    const normPurchasePrice = Math.max(0, round2Decimal(Number.isFinite(purchasePrice) ? purchasePrice : 0));
    const normMinOrderQty = round4Decimal(minOrderQty);
    const normMinStockAlert = Math.max(0, round4Decimal(Number.isFinite(minStockAlert) ? minStockAlert : 0));
    const normBrand = m.brand ? String(m.brand).trim() || null : null;

    const existing = existingBySku.get(sku) || null;
    let diffAction: "CREATE" | "UPDATE" = "CREATE";
    const changedFields: ImportFieldDiff[] = [];
    let willReactivate = false;

    if (existing) {
      diffAction = "UPDATE";
      diffSummary.updateCount += 1;
      willReactivate =
        (existing.status === "ARCHIVED" || !existing.isActive) &&
        resolvedStatus !== "PAUSED" &&
        resolvedStatus !== "ARCHIVED";
      if (willReactivate) diffSummary.reactivateCount += 1;

      const nextWholesaleEquiv =
        normBulkPrice !== null && normMult > 0
          ? round2Decimal(normBulkPrice / normMult)
          : normPartialPrice ?? 0;
      const nextRetailEquiv = normPartialPrice ?? nextWholesaleEquiv;

      const pushDiff = (field: string, before: unknown, after: unknown) => {
        if (before !== after) changedFields.push({ field, before, after });
      };
      pushDiff("nameAr", existing.nameAr, nameAr);
      pushDiff("nameEn", existing.nameEn, nameEn);
      if (barcode !== null) pushDiff("barcode", existing.barcode ?? null, barcode);
      if (normBrand !== null) pushDiff("brand", existing.brand ?? null, normBrand);
      pushDiff("wholesalePrice", round2Decimal(toDecimalNumber(existing.wholesalePrice, 0)), nextWholesaleEquiv);
      pushDiff("retailPrice", round2Decimal(toDecimalNumber(existing.retailPrice, 0)), nextRetailEquiv);
      pushDiff("purchasePrice", round2Decimal(toDecimalNumber(existing.purchasePrice, 0)), normPurchasePrice);
      pushDiff("minOrderQty", round4Decimal(toDecimalNumber(existing.minOrderQty, 1)), normMinOrderQty);
      pushDiff("minStockAlert", round4Decimal(toDecimalNumber(existing.minStockAlert, 0)), normMinStockAlert);
      pushDiff("status", existing.status, resolvedStatus);
      if (imageCheck.url) pushDiff("imageUrl", existing.imageUrl ?? null, imageCheck.url);
      if (videoCheck.url) pushDiff("shortVideoUrl", existing.shortVideoUrl ?? null, videoCheck.url);
      if (galleryCheck.entries.length > 0) {
        const prevGalleryCount = normalizeMediaGallery(existing.mediaGalleryJson).filter(
          (e) => e.type === "image"
        ).length;
        pushDiff("galleryCount", prevGalleryCount, galleryCheck.entries.length);
      }
      if (changedFields.length === 0 && !willReactivate) {
        diffSummary.unchangedUpdateCount += 1;
      }
    } else {
      diffAction = "CREATE";
      diffSummary.createCount += 1;
    }

    validRows.push({
      rowNumber,
      raw,
      diffAction,
      existingItemId: existing?.id ?? null,
      changedFields,
      willReactivate,
      sku,
      barcode,
      nameAr,
      nameEn,
      brand: normBrand,
      category: m.category ? String(m.category).trim() || null : null,
      subCategory: m.subCategory ? String(m.subCategory).trim() || null : null,
      tags: normalizeTagsInput(m.tags),
      baseUnit: String(m.baseUnit || "حبة").trim() || "حبة",
      packUnitCode: m.packUnitCode ? String(m.packUnitCode).trim().toUpperCase() || null : null,
      packUnitName:
        (m.packUnitName ? String(m.packUnitName).trim() : "") ||
        (proposedUnitConversion?.multiplierToBase ? proposedUnitConversion.packUnitName : null),
      multiplierToBase: normMult,
      allowBulk,
      allowPartial,
      bulkUnitPrice: normBulkPrice,
      partialUnitPrice: normPartialPrice,
      purchasePrice: normPurchasePrice,
      minSellPrice: cleanMinSell,
      dispatchCost: Math.max(0, round2Decimal(Number.isFinite(dispatchCost) ? dispatchCost : 0)),
      taxRate: Math.min(100, Math.max(0, round2Decimal(Number.isFinite(taxRate) ? taxRate : 0))),
      minOrderQty: normMinOrderQty,
      stepQty: round4Decimal(stepQty),
      minStockAlert: normMinStockAlert,
      openingQtyBase: round4Decimal(openingQtyBase),
      warehouseName: m.warehouseName ? String(m.warehouseName).trim() || null : null,
      optionGroupName: m.optionGroupName ? String(m.optionGroupName).trim() || null : null,
      optionValues: normalizeTagsInput(m.optionValues),
      offerTitle: m.offerTitle ? String(m.offerTitle).trim() || null : null,
      offerDiscountPct: Math.min(100, Math.max(0, round2Decimal(Number.isFinite(offerDiscountPct) ? offerDiscountPct : 0))),
      trackBatchOrLot: parseBoolInput(m.trackBatchOrLot, batchCodes.length > 0),
      trackExpiry: parseBoolInput(m.trackExpiry, Boolean(expiryDate)),
      expiryDate,
      productionDate,
      whZone: resolvedWhZone,
      zoneLocation: resolvedZoneLocation,
      zoneBin: resolvedZoneBin,
      batchCodes,
      supplierBatchCode: m.supplierBatchCode ? String(m.supplierBatchCode).trim() || null : null,
      shipmentRef: m.shipmentRef ? String(m.shipmentRef).trim() || null : null,
      countryOfOrigin: m.countryOfOrigin ? String(m.countryOfOrigin).trim() || null : null,
      imageUrl: imageCheck.url,
      galleryEntries: galleryCheck.entries,
      shortVideoUrl: videoCheck.url,
      proposedUnitConversion,
      pricingFlags,
      sharedBarcodeOwnerSku,
      originalBarcodeBeforeRecode,
      status: resolvedStatus,
    });
  }

  return {
    totalRows: params.rawRows.length,
    validRows,
    invalidRows,
    warnings,
    seenSkus: Array.from(seenFileSkus),
    seenBarcodes: Array.from(seenFileBarcodes),
    seenBarcodeOwners: Object.fromEntries(seenFileBarcodeOwners.entries()),
    detectedMapping: params.detectedMapping,
    diffSummary,
  };
}

export function generateImportErrorSheet(
  errors: RowValidationError[],
  format: "xlsx" | "csv" = "xlsx",
  warnings: RowValidationWarning[] = []
): { buffer: Buffer; contentType: string; fileName: string } {
  const flatRows = [
    ...errors.map((e) => ({
      Severity: "ERROR",
      Row_Number: e.rowNumber,
      SKU: e.sku,
      Name_Ar: e.nameAr,
      Error_Codes: e.codes.join(" | "),
      Error_Details: e.messages.join(" ؛ "),
      ...e.raw,
    })),
    ...warnings.map((w) => ({
      Severity: "WARNING",
      Row_Number: w.rowNumber,
      SKU: w.sku,
      Name_Ar: w.nameAr,
      Error_Codes: w.codes.join(" | "),
      Error_Details: w.messages.join(" ؛ "),
      ...(w.raw || {}),
    })),
  ];

  if (format === "csv") {
    const ws = XLSX.utils.json_to_sheet(flatRows);
    const csvBody = XLSX.utils.sheet_to_csv(ws);
    return {
      buffer: Buffer.from(`\uFEFF${csvBody}`, "utf8"),
      contentType: "text/csv; charset=utf-8",
      fileName: "uas-catalog-import-errors.csv",
    };
  }

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(flatRows);
  XLSX.utils.book_append_sheet(wb, ws, "Import_Errors");
  return {
    buffer: XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer,
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    fileName: "uas-catalog-import-errors.xlsx",
  };
}

async function applyImportedCatalogRowsTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    fileName: string;
    validRows: NormalizedImportRow[];
    actor: { userId?: string | null; userRole: string; userDisplay: string };
  }
): Promise<{
  committedItems: Array<{ id: string; sku: string; nameAr: string; diffAction: "CREATE" | "UPDATE" }>;
  createdItemIds: string[];
  createdSkus: string[];
  updatedItemIds: string[];
  updatedSkus: string[];
  updatedBeforeSnapshots: Record<string, ImportUpdatedItemSnapshot>;
}> {
  const hasOpeningQty = params.validRows.some((r) => r.openingQtyBase > 0);
  if (hasOpeningQty) {
    await assertCommercialPostingDateOpenTx(tx, new Date());
  }

  const skusInBatch = Array.from(new Set(params.validRows.map((r) => r.sku).filter(Boolean)));
  const existingBeforeList =
    skusInBatch.length > 0
      ? await tx.inventoryItem.findMany({
          where: { tenantSlug: params.tenantSlug, sku: { in: skusInBatch } },
          select: {
            id: true,
            sku: true,
            barcode: true,
            nameAr: true,
            nameEn: true,
            brand: true,
            wholesalePrice: true,
            retailPrice: true,
            purchasePrice: true,
            minOrderQty: true,
            minStockAlert: true,
            status: true,
            isActive: true,
            archivedAt: true,
            imageUrl: true,
            mediaGalleryJson: true,
            shortVideoUrl: true,
          },
        })
      : [];
  const existingBeforeBySku = new Map(existingBeforeList.map((it) => [normalizeCatalogSku(it.sku), it]));

  const committedItems: Array<{ id: string; sku: string; nameAr: string; diffAction: "CREATE" | "UPDATE" }> = [];
  const createdItemIds: string[] = [];
  const createdSkus: string[] = [];
  const updatedItemIds: string[] = [];
  const updatedSkus: string[] = [];
  const updatedBeforeSnapshots: Record<string, ImportUpdatedItemSnapshot> = {};

  for (const row of params.validRows) {
    const preExisting = existingBeforeBySku.get(row.sku) || null;
    const baseUom = await resolveOrCreateCustomUomTx(tx, {
      customUnitLabel: row.baseUnit,
    });
    const cat = await resolveOrCreateCustomCategoryTx(tx, {
      customCategoryName: row.category,
    });
    const wh = await resolveOrCreateCustomWarehouseTx(tx, {
      customWarehouseName: row.warehouseName,
    });

    const wholesaleBaseEquivalent =
      row.bulkUnitPrice !== null && row.multiplierToBase > 0
        ? round2Decimal(row.bulkUnitPrice / row.multiplierToBase)
        : row.partialUnitPrice ?? 0;

    const mergedGalleryEntries =
      row.imageUrl && row.galleryEntries && row.galleryEntries.length > 0
        ? buildGalleryFromUrls([
            row.imageUrl,
            ...row.galleryEntries.map((g) => g.url).filter((u) => u !== row.imageUrl),
          ])
        : row.galleryEntries || [];

    const itemData = {
      tenantSlug: params.tenantSlug,
      sku: row.sku,
      barcode: row.barcode,
      nameAr: row.nameAr,
      nameEn: row.nameEn,
      brand: row.brand,
      categoryId: cat?.id ?? null,
      subCategory: row.subCategory,
      tagsJson: JSON.stringify(row.tags),
      sectorType: "COMMERCIAL",
      itemType: "STOCKABLE",
      producerCompany: row.brand,
      countryOfOrigin: row.countryOfOrigin ?? null,
      origin: row.countryOfOrigin ?? null,
      productionDate: row.productionDate ?? null,
      expiryDate: row.expiryDate,
      trackBatchOrLot: row.trackBatchOrLot,
      trackExpiry: row.trackExpiry,
      ...(row.imageUrl || mergedGalleryEntries.length > 0
        ? { imageUrl: row.imageUrl || mergedGalleryEntries[0]?.url || null }
        : {}),
      ...(mergedGalleryEntries.length > 0
        ? { mediaGalleryJson: serializeMediaGallery(mergedGalleryEntries) }
        : {}),
      ...(row.shortVideoUrl ? { shortVideoUrl: row.shortVideoUrl } : {}),
      whZone: row.whZone ?? null,
      zoneLocation: row.zoneLocation ?? null,
      zoneBin: row.zoneBin ?? null,
      status: row.status,
      baseUnitId: baseUom.id,
      defaultWarehouseId: wh?.id ?? null,
      purchasePrice: row.purchasePrice,
      dispatchCost: row.dispatchCost ?? 0,
      taxRate: row.taxRate ?? 0,
      wholesalePrice: wholesaleBaseEquivalent,
      retailPrice: row.partialUnitPrice ?? wholesaleBaseEquivalent,
      minSellPrice: row.minSellPrice ?? 0,
      minOrderQty: row.minOrderQty,
      stepQty: row.stepQty,
      allowBulk: row.allowBulk,
      allowPartial: row.allowPartial,
      minStockAlert: row.minStockAlert,
      isActive: row.status !== "PAUSED" && row.status !== "ARCHIVED",
      ...(row.status !== "PAUSED" && row.status !== "ARCHIVED" ? { archivedAt: null } : {}),
    };

    const item = await tx.inventoryItem.upsert({
      where: { sku: row.sku },
      update: itemData,
      create: itemData,
    });

    if (row.originalBarcodeBeforeRecode && row.barcode && tx.barcodeAlias?.create) {
      const existingRecodeAlias = await tx.barcodeAlias.findFirst({
        where: {
          tenantSlug: params.tenantSlug,
          itemId: item.id,
          barcode: row.originalBarcodeBeforeRecode,
        },
        select: { id: true },
      });
      if (!existingRecodeAlias) {
        await tx.barcodeAlias.create({
          data: {
            tenantSlug: params.tenantSlug,
            itemId: item.id,
            barcode: row.originalBarcodeBeforeRecode,
            symbology: detectBarcodeSymbology(row.originalBarcodeBeforeRecode),
            aliasType: "RECODED",
            note: `باركود مكرر في ملف الاستيراد (${params.fileName}) — أُعيد ترميزه تلقائياً إلى ${row.barcode}`,
            isActive: true,
            createdById: params.actor.userId ?? null,
            createdByName: params.actor.userDisplay,
          },
        });
      }
      await appendAuditLogTx(tx, {
        ...params.actor,
        actionType: "BARCODE_AUTO_RECODE",
        entityReference: `Item:${item.sku}`,
        details: `[tenant:${params.tenantSlug}] ${row.originalBarcodeBeforeRecode} -> ${row.barcode} (AUTO_RECODE_DUPLICATES | file:${params.fileName})`,
      });
    }

    if (preExisting) {
      updatedItemIds.push(item.id);
      updatedSkus.push(item.sku);
      if (!updatedBeforeSnapshots[item.id]) {
        updatedBeforeSnapshots[item.id] = {
          nameAr: preExisting.nameAr,
          nameEn: preExisting.nameEn,
          brand: preExisting.brand ?? null,
          barcode: preExisting.barcode ?? null,
          wholesalePrice: round2Decimal(toDecimalNumber(preExisting.wholesalePrice, 0)),
          retailPrice: round2Decimal(toDecimalNumber(preExisting.retailPrice, 0)),
          purchasePrice: round2Decimal(toDecimalNumber(preExisting.purchasePrice, 0)),
          minOrderQty: round4Decimal(toDecimalNumber(preExisting.minOrderQty, 1)),
          minStockAlert: round4Decimal(toDecimalNumber(preExisting.minStockAlert, 0)),
          status: preExisting.status,
          isActive: preExisting.isActive,
          archivedAt: preExisting.archivedAt ? preExisting.archivedAt.toISOString() : null,
          imageUrl: preExisting.imageUrl ?? null,
          mediaGalleryJson: preExisting.mediaGalleryJson ?? "[]",
          shortVideoUrl: preExisting.shortVideoUrl ?? null,
        };
      }
    } else {
      createdItemIds.push(item.id);
      createdSkus.push(item.sku);
    }

    // Save packaging conversion tier if pack unit differs or multiplier > 1
    if (row.packUnitName || row.packUnitCode || row.multiplierToBase > 1) {
      const packUom = await resolveOrCreateCustomUomTx(tx, {
        unitCode: row.packUnitCode,
        customUnitLabel: row.packUnitName || row.packUnitCode || row.baseUnit,
      });
      await tx.itemUnitConversion.upsert({
        where: { itemId_unitId: { itemId: item.id, unitId: packUom.id } },
        update: {
          unitCode: packUom.code,
          unitName: row.packUnitName || packUom.nameAr,
          customUnitLabel: row.packUnitName || null,
          factorToBase: row.multiplierToBase,
          multiplierToBase: row.multiplierToBase,
          allowBulk: row.allowBulk,
          allowPartial: row.allowPartial && row.multiplierToBase === 1,
          bulkUnitPrice: row.bulkUnitPrice,
          partialUnitPrice: row.partialUnitPrice,
          sellPrice: row.bulkUnitPrice ?? row.partialUnitPrice,
          minOrderQty: row.minOrderQty,
          stepQty: row.stepQty,
          isDefaultSalesUnit: true,
        },
        create: {
          itemId: item.id,
          unitId: packUom.id,
          unitCode: packUom.code,
          unitName: row.packUnitName || packUom.nameAr,
          customUnitLabel: row.packUnitName || null,
          factorToBase: row.multiplierToBase,
          multiplierToBase: row.multiplierToBase,
          allowBulk: row.allowBulk,
          allowPartial: row.allowPartial && row.multiplierToBase === 1,
          bulkUnitPrice: row.bulkUnitPrice,
          partialUnitPrice: row.partialUnitPrice,
          sellPrice: row.bulkUnitPrice ?? row.partialUnitPrice,
          minOrderQty: row.minOrderQty,
          stepQty: row.stepQty,
          isDefaultSalesUnit: true,
        },
      });
    }

    // Option group + values
    if (row.optionGroupName && row.optionValues.length > 0) {
      await tx.itemOptionGroup.deleteMany({ where: { itemId: item.id } });
      const group = await tx.itemOptionGroup.create({
        data: {
          tenantSlug: params.tenantSlug,
          itemId: item.id,
          code: slugifyLookupCode(row.optionGroupName, "OPT"),
          nameAr: row.optionGroupName,
          isCustom: true,
          sortOrder: 0,
        },
      });
      for (let vIdx = 0; vIdx < row.optionValues.length; vIdx++) {
        const valLabel = row.optionValues[vIdx];
        await tx.itemOptionValue.create({
          data: {
            groupId: group.id,
            valueCode: slugifyLookupCode(valLabel, "VAL"),
            labelAr: valLabel,
            isCustom: true,
            sortOrder: vIdx,
          },
        });
      }
    }

    // Special offer if provided
    if (row.offerTitle && row.offerDiscountPct > 0) {
      const existingOffer = await tx.itemSpecialOffer.findFirst({
        where: { itemId: item.id, titleAr: row.offerTitle },
      });
      if (!existingOffer) {
        await tx.itemSpecialOffer.create({
          data: {
            tenantSlug: params.tenantSlug,
            itemId: item.id,
            titleAr: row.offerTitle,
            offerType: "PERCENTAGE",
            saleModeTarget: "BOTH",
            discountPct: row.offerDiscountPct,
            minQty: 1,
            badgeLabelAr: `خصم ${row.offerDiscountPct}%`,
            isActive: true,
            createdById: params.actor.userId ?? null,
          },
        });
      }
    }

    // Opening Stock Bucket
    if (wh?.id && row.openingQtyBase > 0) {
      const existingBal = await tx.stockBalance.findUnique({
        where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
      });
      const existingMvCount = existingBal
        ? await tx.stockMovement.count({ where: { itemId: item.id } })
        : 0;
      const isZeroPlaceholderBal = Boolean(
        existingBal &&
          existingMvCount === 0 &&
          toDecimalNumber(existingBal.onHandBaseQty, 0) === 0 &&
          toDecimalNumber(existingBal.qtyOnHandBase, 0) === 0 &&
          toDecimalNumber(existingBal.reservedBaseQty, 0) === 0 &&
          toDecimalNumber(existingBal.outboundStagedBaseQty, 0) === 0
      );
      if (!existingBal || isZeroPlaceholderBal) {
        if (existingBal) {
          await tx.stockBalance.update({
            where: { id: existingBal.id },
            data: {
              qtyOnHandBase: row.openingQtyBase,
              onHandBaseQty: row.openingQtyBase,
              availableBaseQty: row.openingQtyBase,
              avgUnitCostBase: row.purchasePrice,
              whZone: row.whZone ?? null,
              zoneLocation: row.zoneLocation ?? null,
              zoneBin: row.zoneBin ?? null,
            },
          });
        } else {
          await tx.stockBalance.create({
            data: {
              tenantSlug: params.tenantSlug,
              itemId: item.id,
              warehouseId: wh.id,
              qtyOnHandBase: row.openingQtyBase,
              onHandBaseQty: row.openingQtyBase,
              reservedBaseQty: 0,
              outboundStagedBaseQty: 0,
              availableBaseQty: row.openingQtyBase,
              avgUnitCostBase: row.purchasePrice,
              whZone: row.whZone ?? null,
              zoneLocation: row.zoneLocation ?? null,
              zoneBin: row.zoneBin ?? null,
            },
          });
        }
        const batches = row.batchCodes && row.batchCodes.length > 0 ? row.batchCodes : [null];
        let remQty = row.openingQtyBase;
        for (let bIdx = 0; bIdx < batches.length; bIdx++) {
          const isLast = bIdx === batches.length - 1;
          const lotQty = isLast ? round4Decimal(remQty) : round4Decimal(dDiv(row.openingQtyBase, batches.length, 4));
          remQty = dSub(remQty, lotQty, 4);
          if (!(lotQty > 0)) continue;
          await tx.inventoryLot.create({
            data: {
              lotNumber: `LOT-IMP-${Date.now().toString(36).toUpperCase()}-${row.rowNumber}-${bIdx + 1}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`,
              itemId: item.id,
              warehouseId: wh.id,
              grade: item.grade || item.nameAr,
              initialQuantity: lotQty,
              currentQuantity: lotQty,
              unitCost: row.purchasePrice,
              batchCode: batches[bIdx],
              supplierBatchCode: row.supplierBatchCode ?? null,
              manufacturedAt: row.productionDate ?? null,
              expiresAt: row.expiryDate ?? null,
              whZone: row.whZone ?? null,
              zoneLocation: row.zoneLocation ?? null,
              zoneBin: row.zoneBin ?? null,
              shipmentRef: row.shipmentRef ?? null,
            },
          });
        }
        const openingMv = await tx.stockMovement.create({
          data: {
            itemId: item.id,
            warehouseId: wh.id,
            movementType: "OPENING",
            enteredQty: row.openingQtyBase,
            enteredUnitId: baseUom.id,
            factorToBase: 1,
            baseQtyDelta: row.openingQtyBase,
            unitCostBase: row.purchasePrice,
            referenceType: "CATALOG_IMPORT",
            referenceId: item.id,
            batchCode: batches[0],
            expiresAt: row.expiryDate ?? null,
            whZone: row.whZone ?? null,
            zoneLocation: row.zoneLocation ?? null,
            zoneBin: row.zoneBin ?? null,
            shipmentRef: row.shipmentRef ?? null,
            notes: `استيراد ملف (${params.fileName}) — رصيد افتتاحي`,
          },
        });
        const openingValue = round2Decimal(dMul(row.openingQtyBase, row.purchasePrice, 4));
        if (openingValue > 0.005) {
          const whCcRow = await tx.warehouse.findUnique({ where: { id: wh.id }, select: { costCenterId: true } });
          const whCcId = whCcRow?.costCenterId ?? null;
          const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
          const controlAccounts = parseAccountingSettings(settingsRow).controlAccounts;
          const invSpec = resolveInventoryGlAccountSpec(item, controlAccounts);
          await postJournalEntry({
            tx,
            date: new Date(),
            reference: `IMP-OPEN-${item.sku}`,
            narrationAr: `قيد رصيد مخزون افتتاحي (${params.fileName}): ${item.nameAr} × ${row.openingQtyBase}`,
            narrationEn: `Catalog Import Opening Inventory (${item.sku})`,
            sourceType: "INVENTORY_MOVEMENT",
            sourceId: openingMv.id,
            costCenterId: whCcId,
            createdById: params.actor.userId ?? undefined,
            status: "POSTED",
            skipApprovalCheck: true,
            lines: [
              {
                ...invSpec,
                debit: openingValue,
                costCenterId: whCcId,
                memo: `وارد مخزون افتتاحي: ${item.nameAr}`,
              },
              {
                accountCode: controlAccounts.capitalAccount || "311101",
                credit: openingValue,
                costCenterId: whCcId,
                memo: `مقابل أرصدة مخزون افتتاحية (${item.sku})`,
              },
            ],
          });
        }
      }
    }

    await ensureItemDefaultStockBucketTx(tx, {
      tenantSlug: params.tenantSlug,
      itemId: item.id,
      defaultWarehouseId: wh?.id ?? null,
      purchasePrice: row.purchasePrice,
    });
    await syncInventoryItemToPortalBoardTx(tx, {
      itemId: item.id,
      actor: params.actor,
    });

    committedItems.push({
      id: item.id,
      sku: item.sku,
      nameAr: item.nameAr,
      diffAction: preExisting ? "UPDATE" : "CREATE",
    });
  }

  return {
    committedItems,
    createdItemIds,
    createdSkus,
    updatedItemIds,
    updatedSkus,
    updatedBeforeSnapshots,
  };
}

export async function commitCatalogImportBatchTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    fileName: string;
    fileFormat: "XLSX" | "CSV" | "JSON";
    validation: ValidationSummary;
    commitValidOnly?: boolean;
    duplicatePolicy?: "UPDATE" | "REJECT";
    idempotencyKey?: string | null;
    actor: { userId?: string | null; userRole: string; userDisplay: string };
  }
) {
  const applied = await applyImportedCatalogRowsTx(tx, {
    tenantSlug: params.tenantSlug,
    fileName: params.fileName,
    validRows: params.validation.validRows,
    actor: params.actor,
  });

  const nowIso = new Date().toISOString();
  const batchNumber = `IMP-${Date.now().toString(36).toUpperCase()}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
  const status =
    params.validation.invalidRows.length > 0 && params.commitValidOnly
      ? "PARTIAL_ERRORS"
      : "COMMITTED";

  const diffSummary: ImportDiffSummary = params.validation.diffSummary || {
    ...createEmptyDiffSummary(),
    createCount: applied.createdItemIds.length,
    updateCount: applied.updatedItemIds.length,
  };

  const chunkProgress: ImportChunkProgress = {
    chunked: false,
    chunkSize: Math.max(1, params.validation.totalRows),
    totalChunks: 1,
    completedChunks: [0],
    completedChunksCount: 1,
    processedRows: params.validation.totalRows,
    totalFileRows: params.validation.totalRows,
    nextChunkIndex: null,
  };

  const batch = await tx.catalogImportBatch.create({
    data: {
      tenantSlug: params.tenantSlug,
      batchNumber,
      idempotencyKey: params.idempotencyKey || null,
      fileName: params.fileName,
      fileFormat: params.fileFormat,
      mode: "COMMIT",
      status,
      totalRows: params.validation.totalRows,
      validRows: params.validation.validRows.length,
      invalidRows: params.validation.invalidRows.length,
      committedItems: applied.committedItems.length,
      columnMappingJson: JSON.stringify(params.validation.detectedMapping),
      errorsJson: JSON.stringify(params.validation.invalidRows),
      summaryJson: JSON.stringify({
        committedItemIds: applied.committedItems.map((c) => c.id),
        committedSkus: applied.committedItems.map((c) => c.sku),
        createdItemIds: applied.createdItemIds,
        createdSkus: applied.createdSkus,
        updatedItemIds: applied.updatedItemIds,
        updatedSkus: applied.updatedSkus,
        updatedBeforeSnapshots: applied.updatedBeforeSnapshots,
        diffSummary,
        chunkProgress,
        duplicatePolicy: params.duplicatePolicy || "UPDATE",
        commitValidOnly: Boolean(params.commitValidOnly),
        audit: {
          actorId: params.actor.userId ?? null,
          actorName: params.actor.userDisplay,
          actorRole: params.actor.userRole,
          startedAt: nowIso,
          completedAt: nowIso,
        },
        exampleBaseEquivCount: dMul(1, 1, 2),
      }),
      createdById: params.actor.userId ?? null,
      createdByName: params.actor.userDisplay,
    },
  });

  await appendAuditLogTx(tx, {
    ...params.actor,
    actionType: "استيراد كتالوج أصناف من ملف",
    entityReference: `ImportBatch:${batchNumber}`,
    details: `[tenant:${params.tenantSlug}] اعتماد ${applied.committedItems.length} صنفاً (إنشاء: ${applied.createdItemIds.length}، تحديث: ${applied.updatedItemIds.length}، مرفوض: ${params.validation.invalidRows.length}) من ${params.fileName}`,
  });

  return {
    batch,
    committedItems: applied.committedItems,
    createdCount: applied.createdItemIds.length,
    updatedCount: applied.updatedItemIds.length,
    diffSummary,
    chunkProgress,
  };
}

export async function commitCatalogImportChunkTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    existingBatchId?: string | null;
    fileName: string;
    fileFormat: "XLSX" | "CSV" | "JSON";
    validation: ValidationSummary;
    chunkIndex: number;
    totalChunks: number;
    chunkSize: number;
    totalFileRows: number;
    commitValidOnly?: boolean;
    duplicatePolicy?: "UPDATE" | "REJECT";
    idempotencyKey?: string | null;
    actor: { userId?: string | null; userRole: string; userDisplay: string };
  }
) {
  const nowIso = new Date().toISOString();
  const safeTotalChunks = Math.max(1, Math.floor(params.totalChunks));
  const safeChunkIndex = Math.max(0, Math.min(safeTotalChunks - 1, Math.floor(params.chunkIndex)));
  const safeChunkSize = normalizeImportChunkSize(params.chunkSize);

  let existingBatch: {
    id: string;
    tenantSlug: string;
    batchNumber: string;
    totalRows: number;
    validRows: number;
    invalidRows: number;
    committedItems: number;
    errorsJson: string;
    summaryJson: string;
    status: string;
  } | null = null;

  if (params.existingBatchId) {
    const found = await tx.catalogImportBatch.findUnique({
      where: { id: params.existingBatchId },
      select: {
        id: true,
        tenantSlug: true,
        batchNumber: true,
        totalRows: true,
        validRows: true,
        invalidRows: true,
        committedItems: true,
        errorsJson: true,
        summaryJson: true,
        status: true,
      },
    });
    if (!found) {
      throw new Error("BATCH_NOT_FOUND: دفعة الاستيراد غير موجودة.");
    }
    if (found.tenantSlug !== params.tenantSlug) {
      throw new Error("TENANT_SCOPE_MISMATCH: لا يمكن استكمال دفعة استيراد تابعة لمنشأة أخرى.");
    }
    existingBatch = found;
  }

  let prevSummary: Record<string, unknown> = {};
  let prevErrors: RowValidationError[] = [];
  if (existingBatch) {
    try {
      prevSummary = JSON.parse(existingBatch.summaryJson || "{}") as Record<string, unknown>;
    } catch {
      prevSummary = {};
    }
    try {
      prevErrors = JSON.parse(existingBatch.errorsJson || "[]") as RowValidationError[];
    } catch {
      prevErrors = [];
    }
  }

  const prevChunkProgress = (prevSummary.chunkProgress as Partial<ImportChunkProgress> | undefined) || {};
  const prevCompletedChunks = Array.isArray(prevChunkProgress.completedChunks)
    ? prevChunkProgress.completedChunks.filter((x): x is number => typeof x === "number")
    : [];

  // Idempotent replay of an already-committed chunk index
  if (existingBatch && prevCompletedChunks.includes(safeChunkIndex)) {
    const prevDiff = (prevSummary.diffSummary as ImportDiffSummary | undefined) || createEmptyDiffSummary();
    return {
      batch: existingBatch,
      committedItems: [] as Array<{ id: string; sku: string; nameAr: string; diffAction: "CREATE" | "UPDATE" }>,
      chunkAlreadyCommitted: true,
      createdCount: 0,
      updatedCount: 0,
      diffSummary: prevDiff,
      chunkProgress: {
        chunked: true,
        chunkSize: safeChunkSize,
        totalChunks: safeTotalChunks,
        completedChunks: prevCompletedChunks,
        completedChunksCount: prevCompletedChunks.length,
        processedRows: Number(prevChunkProgress.processedRows || existingBatch.validRows + existingBatch.invalidRows),
        totalFileRows: Math.max(params.totalFileRows, existingBatch.totalRows),
        nextChunkIndex: prevChunkProgress.nextChunkIndex ?? null,
      } as ImportChunkProgress,
    };
  }

  const applied = await applyImportedCatalogRowsTx(tx, {
    tenantSlug: params.tenantSlug,
    fileName: params.fileName,
    validRows: params.validation.validRows,
    actor: params.actor,
  });

  const mergedCommittedIds = Array.from(
    new Set([
      ...((prevSummary.committedItemIds as string[] | undefined) || []),
      ...applied.committedItems.map((c) => c.id),
    ])
  );
  const mergedCommittedSkus = Array.from(
    new Set([
      ...((prevSummary.committedSkus as string[] | undefined) || []),
      ...applied.committedItems.map((c) => c.sku),
    ])
  );
  const mergedCreatedIds = Array.from(
    new Set([
      ...((prevSummary.createdItemIds as string[] | undefined) || []),
      ...applied.createdItemIds,
    ])
  );
  const mergedCreatedSkus = Array.from(
    new Set([
      ...((prevSummary.createdSkus as string[] | undefined) || []),
      ...applied.createdSkus,
    ])
  );
  const mergedUpdatedIds = Array.from(
    new Set([
      ...((prevSummary.updatedItemIds as string[] | undefined) || []),
      ...applied.updatedItemIds,
    ])
  );
  const mergedUpdatedSkus = Array.from(
    new Set([
      ...((prevSummary.updatedSkus as string[] | undefined) || []),
      ...applied.updatedSkus,
    ])
  );
  const prevSnapshots =
    (prevSummary.updatedBeforeSnapshots as Record<string, ImportUpdatedItemSnapshot> | undefined) || {};
  const mergedSnapshots: Record<string, ImportUpdatedItemSnapshot> = {
    ...applied.updatedBeforeSnapshots,
    ...prevSnapshots, // Preserve earliest pre-import snapshot across chunks
  };

  const mergedErrors = [...prevErrors, ...params.validation.invalidRows];
  const mergedDiffSummary = mergeDiffSummaries(
    (prevSummary.diffSummary as Partial<ImportDiffSummary> | undefined) || {},
    params.validation.diffSummary
  );

  const completedChunks = Array.from(new Set([...prevCompletedChunks, safeChunkIndex])).sort((a, b) => a - b);
  let nextChunkIndex: number | null = null;
  for (let idx = 0; idx < safeTotalChunks; idx++) {
    if (!completedChunks.includes(idx)) {
      nextChunkIndex = idx;
      break;
    }
  }
  const isComplete = completedChunks.length >= safeTotalChunks;
  const totalProcessedRows =
    Number(prevChunkProgress.processedRows || 0) + params.validation.totalRows;
  const totalFileRows = Math.max(params.totalFileRows, totalProcessedRows, existingBatch?.totalRows || 0);

  const chunkProgress: ImportChunkProgress = {
    chunked: true,
    chunkSize: safeChunkSize,
    totalChunks: safeTotalChunks,
    completedChunks,
    completedChunksCount: completedChunks.length,
    processedRows: totalProcessedRows,
    totalFileRows,
    nextChunkIndex,
    failedChunkIndex: null,
    lastError: null,
  };

  const totalValidAccum = (existingBatch?.validRows || 0) + params.validation.validRows.length;
  const totalInvalidAccum = (existingBatch?.invalidRows || 0) + params.validation.invalidRows.length;
  const status = !isComplete
    ? "PARTIAL_COMMITTED"
    : totalInvalidAccum > 0 && params.commitValidOnly
      ? "PARTIAL_ERRORS"
      : "COMMITTED";

  const prevAudit = (prevSummary.audit as Record<string, unknown> | undefined) || {};
  const nextSummaryObj = {
    ...prevSummary,
    committedItemIds: mergedCommittedIds,
    committedSkus: mergedCommittedSkus,
    createdItemIds: mergedCreatedIds,
    createdSkus: mergedCreatedSkus,
    updatedItemIds: mergedUpdatedIds,
    updatedSkus: mergedUpdatedSkus,
    updatedBeforeSnapshots: mergedSnapshots,
    diffSummary: mergedDiffSummary,
    chunkProgress,
    duplicatePolicy: params.duplicatePolicy || "UPDATE",
    commitValidOnly: Boolean(params.commitValidOnly),
    audit: {
      actorId: params.actor.userId ?? null,
      actorName: params.actor.userDisplay,
      actorRole: params.actor.userRole,
      startedAt: (prevAudit.startedAt as string | undefined) || nowIso,
      completedAt: isComplete ? nowIso : null,
      lastChunkAt: nowIso,
    },
  };

  const batch = existingBatch
    ? await tx.catalogImportBatch.update({
        where: { id: existingBatch.id },
        data: {
          status,
          totalRows: totalFileRows,
          validRows: totalValidAccum,
          invalidRows: totalInvalidAccum,
          committedItems: mergedCommittedIds.length,
          errorsJson: JSON.stringify(mergedErrors),
          summaryJson: JSON.stringify(nextSummaryObj),
        },
      })
    : await tx.catalogImportBatch.create({
        data: {
          tenantSlug: params.tenantSlug,
          batchNumber: `IMP-${Date.now().toString(36).toUpperCase()}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`,
          idempotencyKey: params.idempotencyKey || null,
          fileName: params.fileName,
          fileFormat: params.fileFormat,
          mode: "COMMIT",
          status,
          totalRows: totalFileRows,
          validRows: totalValidAccum,
          invalidRows: totalInvalidAccum,
          committedItems: mergedCommittedIds.length,
          columnMappingJson: JSON.stringify(params.validation.detectedMapping),
          errorsJson: JSON.stringify(mergedErrors),
          summaryJson: JSON.stringify(nextSummaryObj),
          createdById: params.actor.userId ?? null,
          createdByName: params.actor.userDisplay,
        },
      });

  if (isComplete) {
    await appendAuditLogTx(tx, {
      ...params.actor,
      actionType: "استيراد كتالوج أصناف مجزأ (دفعات ذرية)",
      entityReference: `ImportBatch:${batch.batchNumber}`,
      details: `[tenant:${params.tenantSlug}] اكتمال ${safeTotalChunks} دفعة فرعية (حجم ${safeChunkSize}) — اعتماد ${mergedCommittedIds.length} صنفاً (إنشاء: ${mergedCreatedIds.length}، تحديث: ${mergedUpdatedIds.length}، أخطاء: ${totalInvalidAccum}) من ${params.fileName}`,
    });
  }

  return {
    batch,
    committedItems: applied.committedItems,
    chunkAlreadyCommitted: false,
    createdCount: applied.createdItemIds.length,
    updatedCount: applied.updatedItemIds.length,
    diffSummary: mergedDiffSummary,
    chunkProgress,
  };
}

export function serializeImportBatch(row: {
  id: string;
  tenantSlug: string;
  batchNumber: string;
  fileName: string;
  fileFormat: string;
  mode: string;
  status: string;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  committedItems: number;
  errorsJson: string;
  summaryJson: string;
  createdByName: string | null;
  createdAt: Date;
}) {
  let errors: RowValidationError[] = [];
  let summary: Record<string, unknown> = {};
  try {
    errors = toDecimalNumber(row.invalidRows) >= 0 ? JSON.parse(row.errorsJson || "[]") : [];
  } catch {
    errors = [];
  }
  try {
    summary = JSON.parse(row.summaryJson || "{}");
  } catch {
    summary = {};
  }

  const diffSummary = (summary.diffSummary as ImportDiffSummary | undefined) || null;
  const chunkProgress = (summary.chunkProgress as ImportChunkProgress | undefined) || null;
  const audit = (summary.audit as Record<string, unknown> | undefined) || {};
  const cleanedUpAt = typeof summary.cleanedUpAt === "string" ? summary.cleanedUpAt : null;
  const cleanupSkippedCount = Number(summary.cleanupSkippedCount ?? 0);
  const canRollback =
    row.mode === "COMMIT" &&
    row.committedItems > 0 &&
    row.status !== "CLEANED_UP" &&
    row.status !== "ROLLED_BACK" &&
    !(cleanedUpAt && cleanupSkippedCount === 0);

  return {
    ...row,
    errors,
    summary,
    diffSummary,
    chunkProgress,
    audit: {
      ...audit,
      cleanedUpAt,
      cleanedUpByName: typeof summary.cleanedUpByName === "string" ? summary.cleanedUpByName : null,
      cleanupDeletedCount:
        summary.cleanupDeletedCount !== undefined ? Number(summary.cleanupDeletedCount) : undefined,
      cleanupRestoredCount:
        summary.cleanupRestoredCount !== undefined ? Number(summary.cleanupRestoredCount) : undefined,
      cleanupArchivedCount:
        summary.cleanupArchivedCount !== undefined ? Number(summary.cleanupArchivedCount) : undefined,
      cleanupSkippedCount:
        summary.cleanupSkippedCount !== undefined ? Number(summary.cleanupSkippedCount) : undefined,
    },
    hasErrors: row.invalidRows > 0 || errors.length > 0,
    canRollback,
  };
}
