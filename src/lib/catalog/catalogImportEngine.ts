import crypto from "node:crypto";
import * as XLSX from "xlsx";
import type { Prisma } from "@prisma/client";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import {
  normalizeTagsInput,
  resolveOrCreateCustomCategoryTx,
  resolveOrCreateCustomUomTx,
  resolveOrCreateCustomWarehouseTx,
} from "@/lib/catalog/intensiveCatalogEngine";
import { dMul, round2Decimal, round4Decimal, toDecimalNumber } from "@/lib/decimalMath";
import { slugifyLookupCode } from "@/lib/multiUnitInventoryEngine";
import { appendAuditLogTx } from "@/lib/serverBootstrap";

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
  | "purchasePrice"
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
  | "status";

export interface CatalogTemplateColumn {
  key: CatalogImportField;
  headerEn: string;
  headerAr: string;
  aliases: string[];
}

export const CATALOG_TEMPLATE_COLUMNS: CatalogTemplateColumn[] = [
  { key: "sku", headerEn: "sku", headerAr: "رمز الصنف (SKU)", aliases: ["sku", "item_code", "code", "رمز الصنف", "الكود"] },
  { key: "barcode", headerEn: "barcode", headerAr: "الباركود", aliases: ["barcode", "gtin", "ean", "الباركود"] },
  { key: "nameAr", headerEn: "nameAr", headerAr: "اسم الصنف (عربي)", aliases: ["namear", "name_ar", "titlear", "اسم الصنف", "الاسم"] },
  { key: "nameEn", headerEn: "nameEn", headerAr: "اسم الصنف (إنجليزي)", aliases: ["nameen", "name_en", "titleen", "الاسم الانجليزي"] },
  { key: "brand", headerEn: "brand", headerAr: "العلامة التجارية", aliases: ["brand", "producercompany", "العلامة التجارية", "الماركة"] },
  { key: "category", headerEn: "category", headerAr: "التصنيف الرئيسي", aliases: ["category", "categorylabel", "التصنيف", "الفئة"] },
  { key: "subCategory", headerEn: "subCategory", headerAr: "التصنيف الفرعي", aliases: ["subcategory", "sub_category", "التصنيف الفرعي"] },
  { key: "tags", headerEn: "tags", headerAr: "الوسوم", aliases: ["tags", "keywords", "الوسوم"] },
  { key: "baseUnit", headerEn: "baseUnit", headerAr: "الوحدة الأساسية", aliases: ["baseunit", "base_unit", "الوحدة الأساسية"] },
  { key: "packUnitCode", headerEn: "packUnitCode", headerAr: "كود وحدة التعبئة", aliases: ["packunitcode", "unitcode", "كود الوحدة"] },
  { key: "packUnitName", headerEn: "packUnitName", headerAr: "اسم وحدة التعبئة", aliases: ["packunitname", "unitname", "unitlabel", "وحدة التعبئة"] },
  { key: "multiplierToBase", headerEn: "multiplierToBase", headerAr: "معامل التحويل للأساسي", aliases: ["multipliertobase", "factortobase", "multiplier", "معامل التحويل"] },
  { key: "allowBulk", headerEn: "allowBulk", headerAr: "تفعيل الجملة", aliases: ["allowbulk", "allow_bulk", "جملة", "تفعيل الجملة"] },
  { key: "allowPartial", headerEn: "allowPartial", headerAr: "تفعيل التجزئة", aliases: ["allowpartial", "allow_partial", "تجزئة", "تفعيل التجزئة"] },
  { key: "bulkUnitPrice", headerEn: "bulkUnitPrice", headerAr: "سعر الجملة", aliases: ["bulkunitprice", "wholesaleprice", "سعر الجملة"] },
  { key: "partialUnitPrice", headerEn: "partialUnitPrice", headerAr: "سعر التجزئة للوحدة الأساسية", aliases: ["partialunitprice", "retailprice", "سعر التجزئة"] },
  { key: "purchasePrice", headerEn: "purchasePrice", headerAr: "سعر التكلفة الأساسي (داخلي)", aliases: ["purchaseprice", "cost", "التكلفة", "سعر الشراء"] },
  { key: "minOrderQty", headerEn: "minOrderQty", headerAr: "الحد الأدنى للطلب", aliases: ["minorderqty", "min_qty", "الحد الأدنى"] },
  { key: "stepQty", headerEn: "stepQty", headerAr: "خطوة الطلب", aliases: ["stepqty", "step_qty", "الزيادة", "خطوة الطلب"] },
  { key: "minStockAlert", headerEn: "minStockAlert", headerAr: "حد إعادة الطلب", aliases: ["minstockalert", "reorderpoint", "حد التنبيه"] },
  { key: "openingQtyBase", headerEn: "openingQtyBase", headerAr: "الرصيد الافتتاحي (أساسي)", aliases: ["openingqtybase", "openingqty", "الرصيد الافتتاحي"] },
  { key: "warehouseName", headerEn: "warehouseName", headerAr: "المستودع", aliases: ["warehousename", "warehouse", "المستودع"] },
  { key: "optionGroupName", headerEn: "optionGroupName", headerAr: "مجموعة الخيارات", aliases: ["optiongroupname", "optiongroup", "مجموعة الخيارات"] },
  { key: "optionValues", headerEn: "optionValues", headerAr: "قيم الخيارات", aliases: ["optionvalues", "options", "الخيارات"] },
  { key: "offerTitle", headerEn: "offerTitle", headerAr: "عنوان العرض الخاص", aliases: ["offertitle", "offer", "العرض الخاص"] },
  { key: "offerDiscountPct", headerEn: "offerDiscountPct", headerAr: "نسبة خصم العرض %", aliases: ["offerdiscountpct", "discountpct", "نسبة الخصم"] },
  { key: "trackBatchOrLot", headerEn: "trackBatchOrLot", headerAr: "تتبع التشغيلة", aliases: ["trackbatchorlot", "tracklot", "تتبع التشغيلة"] },
  { key: "trackExpiry", headerEn: "trackExpiry", headerAr: "تتبع الصلاحية", aliases: ["trackexpiry", "تتبع الصلاحية"] },
  { key: "expiryDate", headerEn: "expiryDate", headerAr: "تاريخ الانتهاء YYYY-MM-DD", aliases: ["expirydate", "تاريخ الانتهاء"] },
  { key: "status", headerEn: "status", headerAr: "الحالة", aliases: ["status", "الحالة"] },
];

export const SAMPLE_TEMPLATE_ROWS: Array<Record<CatalogImportField, string | number | boolean>> = [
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

export interface NormalizedImportRow {
  rowNumber: number;
  raw: Record<string, unknown>;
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

export interface ValidationSummary {
  totalRows: number;
  validRows: NormalizedImportRow[];
  invalidRows: RowValidationError[];
  detectedMapping: Record<string, CatalogImportField>;
}

function parseBoolInput(v: unknown, defaultVal: boolean): boolean {
  if (v === undefined || v === null || String(v).trim() === "") return defaultVal;
  if (typeof v === "boolean") return v;
  const s = String(v).trim().toLowerCase();
  if (["true", "1", "yes", "y", "نعم", "مفعل", "صح"].includes(s)) return true;
  if (["false", "0", "no", "n", "لا", "معطل", "خطأ"].includes(s)) return false;
  return defaultVal;
}

function normalizeExpiryDateValue(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v === "number" && Number.isFinite(v) && v > 0) {
    const parsed = XLSX.SSF.parse_date_code(v);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      return `${String(parsed.y).padStart(4, "0")}-${String(parsed.m).padStart(2, "0")}-${String(parsed.d).padStart(2, "0")}`;
    }
  }
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return v.toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return s.slice(0, 10);
}

function normalizeHeaderToken(header: string): string {
  return header.trim().toLowerCase().replace(/[\s_-]+/g, "");
}

export function buildColumnMapping(
  headers: string[],
  customMapping?: Record<string, string>
): Record<string, CatalogImportField> {
  const result: Record<string, CatalogImportField> = {};
  const validFields = new Set<string>(CATALOG_TEMPLATE_COLUMNS.map((c) => c.key));

  for (const h of headers) {
    const customTarget = customMapping?.[h];
    if (customTarget && validFields.has(customTarget)) {
      result[h] = customTarget as CatalogImportField;
      continue;
    }
    const token = normalizeHeaderToken(h);
    const matched = CATALOG_TEMPLATE_COLUMNS.find(
      (col) =>
        normalizeHeaderToken(col.key) === token ||
        normalizeHeaderToken(col.headerAr) === token ||
        col.aliases.some((a) => normalizeHeaderToken(a) === token)
    );
    if (matched) {
      result[h] = matched.key;
    }
  }
  return result;
}

export function generateCatalogImportTemplate(format: "xlsx" | "csv" = "xlsx"): {
  buffer: Buffer;
  contentType: string;
  fileName: string;
} {
  const sheetRows = SAMPLE_TEMPLATE_ROWS.map((row) => {
    const out: Record<string, unknown> = {};
    for (const col of CATALOG_TEMPLATE_COLUMNS) {
      out[col.headerEn] = row[col.key] ?? "";
    }
    return out;
  });

  if (format === "csv") {
    const ws = XLSX.utils.json_to_sheet(sheetRows, {
      header: CATALOG_TEMPLATE_COLUMNS.map((c) => c.headerEn),
    });
    const csvBody = XLSX.utils.sheet_to_csv(ws);
    const buffer = Buffer.from(`\uFEFF${csvBody}`, "utf8");
    return {
      buffer,
      contentType: "text/csv; charset=utf-8",
      fileName: "uas-catalog-import-template.csv",
    };
  }

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(sheetRows, {
    header: CATALOG_TEMPLATE_COLUMNS.map((c) => c.headerEn),
  });
  XLSX.utils.book_append_sheet(wb, ws, "Catalog_Template");

  const guideRows = CATALOG_TEMPLATE_COLUMNS.map((c) => ({
    Column_Key: c.headerEn,
    Arabic_Label: c.headerAr,
  }));
  const guideWs = XLSX.utils.json_to_sheet(guideRows);
  XLSX.utils.book_append_sheet(wb, guideWs, "Field_Guide_AR");

  const buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
  return {
    buffer,
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    fileName: "uas-catalog-import-template.xlsx",
  };
}

export function parseCatalogImportInput(params: {
  buffer?: Buffer;
  csvText?: string;
  rows?: Array<Record<string, unknown>>;
  columnMapping?: Record<string, string>;
}): {
  rawRows: Array<Record<string, unknown>>;
  detectedMapping: Record<string, CatalogImportField>;
  fileFormat: "XLSX" | "CSV" | "JSON";
} {
  if (Array.isArray(params.rows)) {
    const headers = Array.from(new Set(params.rows.flatMap((r) => Object.keys(r || {}))));
    return {
      rawRows: params.rows,
      detectedMapping: buildColumnMapping(headers, params.columnMapping),
      fileFormat: "JSON",
    };
  }

  const wb = params.buffer
    ? XLSX.read(params.buffer, { type: "buffer" })
    : XLSX.read((params.csvText || "").replace(/^\uFEFF/, ""), { type: "string" });
  const firstSheetName = wb.SheetNames[0];
  if (!firstSheetName) {
    return { rawRows: [], detectedMapping: {}, fileFormat: params.buffer ? "XLSX" : "CSV" };
  }
  const sheet = wb.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: "",
    raw: true,
  });
  const headers = Array.from(new Set(rawRows.flatMap((r) => Object.keys(r || {}))));
  return {
    rawRows,
    detectedMapping: buildColumnMapping(headers, params.columnMapping),
    fileFormat: params.csvText ? "CSV" : "XLSX",
  };
}

function mapRawRow(
  raw: Record<string, unknown>,
  mapping: Record<string, CatalogImportField>
): Record<string, unknown> {
  const mapped: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    const field = mapping[k] || (CATALOG_TEMPLATE_COLUMNS.some((c) => c.key === k) ? (k as CatalogImportField) : undefined);
    if (field) {
      mapped[field] = v;
    }
  }
  return mapped;
}

export async function validateCatalogImportRows(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    rawRows: Array<Record<string, unknown>>;
    detectedMapping: Record<string, CatalogImportField>;
    duplicatePolicy?: "UPDATE" | "REJECT";
  }
): Promise<ValidationSummary> {
  const duplicatePolicy = params.duplicatePolicy || "UPDATE";
  const existingItems = await tx.inventoryItem.findMany({
    where: { tenantSlug: params.tenantSlug },
    select: { sku: true, barcode: true },
  });
  const dbSkus = new Set(existingItems.map((i) => i.sku.trim().toUpperCase()));
  const dbBarcodes = new Map<string, string>();
  for (const i of existingItems) {
    if (i.barcode) dbBarcodes.set(i.barcode.trim().toUpperCase(), i.sku.trim().toUpperCase());
  }

  const seenFileSkus = new Set<string>();
  const seenFileBarcodes = new Set<string>();
  const validRows: NormalizedImportRow[] = [];
  const invalidRows: RowValidationError[] = [];

  for (let i = 0; i < params.rawRows.length; i++) {
    const rowNumber = i + 2; // Excel row index (header = 1)
    const raw = params.rawRows[i] || {};
    const m = mapRawRow(raw, params.detectedMapping);

    const codes: string[] = [];
    const messages: string[] = [];

    const skuRaw = String(m.sku ?? "").trim().toUpperCase();
    const sku = skuRaw || "";
    const barcodeRaw = m.barcode ? String(m.barcode).trim() : "";
    const barcode = barcodeRaw ? barcodeRaw.toUpperCase() : null;
    const nameAr = String(m.nameAr ?? "").trim();
    const nameEn = String(m.nameEn ?? nameAr).trim();

    if (!sku) {
      codes.push("MISSING_SKU");
      messages.push("رمز الصنف (SKU) مطلوب");
    } else {
      if (seenFileSkus.has(sku)) {
        codes.push("DUPLICATE_SKU_IN_FILE");
        messages.push(`تكرار رمز الصنف داخل الملف (${sku})`);
      } else if (duplicatePolicy === "REJECT" && dbSkus.has(sku)) {
        codes.push("DUPLICATE_SKU_DB");
        messages.push(`رمز الصنف موجود مسبقاً في قاعدة البيانات (${sku})`);
      }
      seenFileSkus.add(sku);
    }

    if (barcode) {
      if (seenFileBarcodes.has(barcode)) {
        codes.push("DUPLICATE_BARCODE_IN_FILE");
        messages.push(`تكرار الباركود داخل الملف (${barcode})`);
      } else {
        const ownerSku = dbBarcodes.get(barcode);
        if (ownerSku && ownerSku !== sku) {
          codes.push("DUPLICATE_BARCODE_DB");
          messages.push(`الباركود مرتبط مسبقاً بصنف آخر (${ownerSku})`);
        }
      }
      seenFileBarcodes.add(barcode);
    }

    if (!nameAr) {
      codes.push("MISSING_NAME_AR");
      messages.push("اسم الصنف بالعربية مطلوب");
    }

    const multRaw = m.multiplierToBase === "" || m.multiplierToBase === undefined ? 1 : Number(m.multiplierToBase);
    if (!Number.isFinite(multRaw) || multRaw <= 0) {
      codes.push("INVALID_MULTIPLIER");
      messages.push("معامل التحويل إلى الوحدة الأساسية يجب أن يكون أكبر من الصفر");
    }

    const allowBulk = parseBoolInput(m.allowBulk, true);
    const allowPartial = parseBoolInput(m.allowPartial, true);
    if (!allowBulk && !allowPartial) {
      codes.push("NO_SALE_MODE_ENABLED");
      messages.push("يجب تفعيل البيع بالجملة أو التجزئة على الأقل");
    }

    const bulkPriceNum =
      m.bulkUnitPrice !== "" && m.bulkUnitPrice !== undefined && m.bulkUnitPrice !== null
        ? Number(m.bulkUnitPrice)
        : null;
    const partialPriceNum =
      m.partialUnitPrice !== "" && m.partialUnitPrice !== undefined && m.partialUnitPrice !== null
        ? Number(m.partialUnitPrice)
        : null;

    if (allowBulk && (bulkPriceNum === null || !Number.isFinite(bulkPriceNum) || bulkPriceNum <= 0)) {
      codes.push("INVALID_BULK_PRICE");
      messages.push("سعر الجملة يجب أن يكون أكبر من الصفر عند تفعيل البيع بالجملة");
    }
    if (allowPartial && (partialPriceNum === null || !Number.isFinite(partialPriceNum) || partialPriceNum <= 0)) {
      codes.push("INVALID_PARTIAL_PRICE");
      messages.push("سعر التجزئة يجب أن يكون أكبر من الصفر عند تفعيل التجزئة");
    }

    const minOrderQty = m.minOrderQty !== "" && m.minOrderQty !== undefined ? Number(m.minOrderQty) : 1;
    const stepQty = m.stepQty !== "" && m.stepQty !== undefined ? Number(m.stepQty) : 1;
    const minStockAlert = m.minStockAlert !== "" && m.minStockAlert !== undefined ? Number(m.minStockAlert) : 0;
    const openingQtyBase = m.openingQtyBase !== "" && m.openingQtyBase !== undefined ? Number(m.openingQtyBase) : 0;
    const purchasePrice = m.purchasePrice !== "" && m.purchasePrice !== undefined ? Number(m.purchasePrice) : 0;
    const offerDiscountPct = m.offerDiscountPct !== "" && m.offerDiscountPct !== undefined ? Number(m.offerDiscountPct) : 0;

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

    const expiryDate = normalizeExpiryDateValue(m.expiryDate);
    if (expiryDate && !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
      codes.push("INVALID_EXPIRY_DATE");
      messages.push("صيغة تاريخ الانتهاء غير صحيحة (المطلوب YYYY-MM-DD)");
    }

    if (codes.length > 0) {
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

    const rawStatus = m.status ? String(m.status).trim().toUpperCase() : "ACTIVE";
    validRows.push({
      rowNumber,
      raw,
      sku,
      barcode,
      nameAr,
      nameEn,
      brand: m.brand ? String(m.brand).trim() || null : null,
      category: m.category ? String(m.category).trim() || null : null,
      subCategory: m.subCategory ? String(m.subCategory).trim() || null : null,
      tags: normalizeTagsInput(m.tags),
      baseUnit: String(m.baseUnit || "حبة").trim() || "حبة",
      packUnitCode: m.packUnitCode ? String(m.packUnitCode).trim().toUpperCase() || null : null,
      packUnitName: m.packUnitName ? String(m.packUnitName).trim() || null : null,
      multiplierToBase: round4Decimal(multRaw),
      allowBulk,
      allowPartial,
      bulkUnitPrice: bulkPriceNum !== null ? round2Decimal(bulkPriceNum) : null,
      partialUnitPrice: partialPriceNum !== null ? round2Decimal(partialPriceNum) : null,
      purchasePrice: Math.max(0, round2Decimal(purchasePrice)),
      minOrderQty: round4Decimal(minOrderQty),
      stepQty: round4Decimal(stepQty),
      minStockAlert: Math.max(0, round4Decimal(minStockAlert)),
      openingQtyBase: round4Decimal(openingQtyBase),
      warehouseName: m.warehouseName ? String(m.warehouseName).trim() || null : null,
      optionGroupName: m.optionGroupName ? String(m.optionGroupName).trim() || null : null,
      optionValues: normalizeTagsInput(m.optionValues),
      offerTitle: m.offerTitle ? String(m.offerTitle).trim() || null : null,
      offerDiscountPct: Math.min(100, Math.max(0, round2Decimal(offerDiscountPct))),
      trackBatchOrLot: parseBoolInput(m.trackBatchOrLot, false),
      trackExpiry: parseBoolInput(m.trackExpiry, Boolean(expiryDate)),
      expiryDate,
      status: rawStatus || "ACTIVE",
    });
  }

  return {
    totalRows: params.rawRows.length,
    validRows,
    invalidRows,
    detectedMapping: params.detectedMapping,
  };
}

export function generateImportErrorSheet(
  errors: RowValidationError[],
  format: "xlsx" | "csv" = "xlsx"
): { buffer: Buffer; contentType: string; fileName: string } {
  const flatRows = errors.map((e) => ({
    Row_Number: e.rowNumber,
    SKU: e.sku,
    Name_Ar: e.nameAr,
    Error_Codes: e.codes.join(" | "),
    Error_Details: e.messages.join(" ؛ "),
    ...e.raw,
  }));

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

export async function commitCatalogImportBatchTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantSlug: string;
    fileName: string;
    fileFormat: "XLSX" | "CSV" | "JSON";
    validation: ValidationSummary;
    commitValidOnly?: boolean;
    idempotencyKey?: string | null;
    actor: { userId?: string | null; userRole: string; userDisplay: string };
  }
) {
  const hasOpeningQty = params.validation.validRows.some((r) => r.openingQtyBase > 0);
  if (hasOpeningQty) {
    await assertCommercialPostingDateOpenTx(tx, new Date());
  }

  const committedItems: Array<{ id: string; sku: string; nameAr: string }> = [];
  for (const row of params.validation.validRows) {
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
      expiryDate: row.expiryDate,
      trackBatchOrLot: row.trackBatchOrLot,
      trackExpiry: row.trackExpiry,
      status: row.status,
      baseUnitId: baseUom.id,
      defaultWarehouseId: wh?.id ?? null,
      purchasePrice: row.purchasePrice,
      wholesalePrice: wholesaleBaseEquivalent,
      retailPrice: row.partialUnitPrice ?? wholesaleBaseEquivalent,
      minOrderQty: row.minOrderQty,
      stepQty: row.stepQty,
      allowBulk: row.allowBulk,
      allowPartial: row.allowPartial,
      minStockAlert: row.minStockAlert,
      isActive: row.status !== "PAUSED" && row.status !== "ARCHIVED",
    };

    const item = await tx.inventoryItem.upsert({
      where: { sku: row.sku },
      update: itemData,
      create: itemData,
    });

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
      if (!existingBal) {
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
          },
        });
        await tx.stockMovement.create({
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
            notes: `استيراد ملف (${params.fileName}) — رصيد افتتاحي`,
          },
        });
      }
    }

    committedItems.push({ id: item.id, sku: item.sku, nameAr: item.nameAr });
  }

  const batchNumber = `IMP-${Date.now().toString(36).toUpperCase()}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
  const status =
    params.validation.invalidRows.length > 0 && params.commitValidOnly
      ? "PARTIAL_ERRORS"
      : "COMMITTED";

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
      committedItems: committedItems.length,
      columnMappingJson: JSON.stringify(params.validation.detectedMapping),
      errorsJson: JSON.stringify(params.validation.invalidRows),
      summaryJson: JSON.stringify({
        committedSkus: committedItems.map((c) => c.sku),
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
    details: `تم اعتماد ${committedItems.length} صنفاً (${params.validation.invalidRows.length} صف مرفوض) من ${params.fileName}`,
  });

  return { batch, committedItems };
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
  return { ...row, errors, summary };
}
