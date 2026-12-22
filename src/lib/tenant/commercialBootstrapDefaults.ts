import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ensure6GenerationCoaHierarchy, ensureAccountNodeByCode } from "@/lib/accountingCoreEngine";
import { ensurePeriodsForYear } from "@/lib/accounting/periodEngine";
import { ensureDefaultTaxCodes } from "@/lib/accounting/taxEngine";
import {
  DEFAULT_CONTROL_ACCOUNTS,
  DEFAULT_DOCUMENT_SEQUENCES,
  parseTenantAdminConfigJson,
} from "@/lib/accountingSettings";
import {
  ensureDefaultCategoriesSeeded,
  ensureDefaultUomsSeeded,
  ensureDefaultWarehousesSeeded,
} from "@/lib/inventory/defaultSeedHelpers";
import { ensureDefaultPortalSettingsRow } from "@/lib/clientPortal/ensurePortalSchema";
import { reconcileTenantUnifiedCatalog } from "@/lib/catalog/unifiedCatalogService";
import { getActiveTenantSlug } from "@/lib/tenant";

type Db = Prisma.TransactionClient | typeof prisma;

const DEFAULT_PRICE_TIERS = [
  { code: "BULK_WHOLESALE", nameAr: "جملة كبرى", nameEn: "Bulk Wholesale", discountPct: 0, isDefault: false },
  { code: "WHOLESALE", nameAr: "سعر الجملة", nameEn: "Wholesale", discountPct: 0, isDefault: true },
  { code: "PARTIAL_RETAIL", nameAr: "سعر التجزئة / المفرد", nameEn: "Partial / Retail", discountPct: 0, isDefault: false },
  { code: "VIP_DISTRIBUTOR", nameAr: "موزع معتمد / VIP", nameEn: "VIP Distributor", discountPct: 5, isDefault: false },
];

const DEFAULT_TREASURY_PRESETS: Array<{
  code: string;
  glCode: string;
  type: "VAULT" | "BANK" | "WALLET";
  currency: "YER" | "SAR" | "USD";
  nameAr: string;
  nameEn: string;
  providerNameAr: string;
  providerNameEn: string;
  accountNumber: string;
}> = [
  {
    code: "TR-VAULT-YER",
    glCode: "111101",
    type: "VAULT",
    currency: "YER",
    nameAr: "الصندوق الرئيسي - يمني",
    nameEn: "Main Cash Vault - YER",
    providerNameAr: "الخزينة النقدية الرئيسية",
    providerNameEn: "Main Cash Vault",
    accountNumber: "CASH-YER-01",
  },
  {
    code: "TR-VAULT-SAR",
    glCode: "111102",
    type: "VAULT",
    currency: "SAR",
    nameAr: "صندوق الريال السعودي",
    nameEn: "Central Safe - SAR",
    providerNameAr: "الخزينة النقدية - سعودي",
    providerNameEn: "SAR Cash Vault",
    accountNumber: "CASH-SAR-01",
  },
  {
    code: "TR-VAULT-USD",
    glCode: "111103",
    type: "VAULT",
    currency: "USD",
    nameAr: "صندوق الدولار الأمريكي",
    nameEn: "Central Safe - USD",
    providerNameAr: "الخزينة النقدية - دولار",
    providerNameEn: "USD Cash Vault",
    accountNumber: "CASH-USD-01",
  },
  {
    code: "TR-BANK-KURAIMI",
    glCode: "111201",
    type: "BANK",
    currency: "YER",
    nameAr: "بنك الكريمي الإسلامي",
    nameEn: "Kuraimi Islamic Bank",
    providerNameAr: "بنك الكريمي للتمويل الأصغر الإسلامي",
    providerNameEn: "Kuraimi Islamic Bank",
    accountNumber: "KURAIMI-01",
  },
  {
    code: "TR-BANK-QUTAIBI",
    glCode: "111202",
    type: "BANK",
    currency: "YER",
    nameAr: "بنك القطيبي الإسلامي",
    nameEn: "Al-Qutaibi Bank",
    providerNameAr: "بنك القطيبي الإسلامي",
    providerNameEn: "Al-Qutaibi Bank",
    accountNumber: "QUTAIBI-01",
  },
  {
    code: "TR-WALLET-JAWALI",
    glCode: "111203",
    type: "WALLET",
    currency: "YER",
    nameAr: "محفظة فلوسك / جوالي",
    nameEn: "Floosak / Jawali Wallet",
    providerNameAr: "جوالي / فلوسك",
    providerNameEn: "Jawali / Floosak",
    accountNumber: "WALLET-JAWALI-01",
  },
  {
    code: "TR-WALLET-JEEB",
    glCode: "111204",
    type: "WALLET",
    currency: "YER",
    nameAr: "محفظة جيب الإلكترونية",
    nameEn: "Jeeb Electronic Wallet",
    providerNameAr: "محفظة جيب",
    providerNameEn: "Jeeb Wallet",
    accountNumber: "WALLET-JEEB-01",
  },
];

const defaultsTtlCache = new Map<string, number>();
const inflightDefaultsMap = new Map<string, Promise<{ executed: boolean; tenantSlug: string }>>();
const CACHE_TTL_MS = 60_000;

export function invalidateCommercialTenantDefaultsCache(tenantSlug?: string): void {
  if (tenantSlug) {
    for (const k of Array.from(defaultsTtlCache.keys())) {
      if (k === tenantSlug || k.startsWith(`${tenantSlug}:`)) {
        defaultsTtlCache.delete(k);
      }
    }
  } else {
    defaultsTtlCache.clear();
  }
}

export async function ensureCommercialTenantDefaults(
  client?: Db,
  opts?: {
    tenantSlug?: string;
    force?: boolean;
    reconcileCatalog?: boolean;
  }
): Promise<{ executed: boolean; tenantSlug: string }> {
  const tenantSlug = opts?.tenantSlug || getActiveTenantSlug() || "default";
  const reconcileCatalog = opts?.reconcileCatalog !== false;
  const cacheKey = `${tenantSlug}:${reconcileCatalog ? "full" : "core"}`;
  const db: Db = client ?? prisma;

  if (!client && !opts?.force) {
    const cachedAt = defaultsTtlCache.get(cacheKey);
    if (cachedAt && Date.now() - cachedAt < CACHE_TTL_MS) {
      return { executed: false, tenantSlug };
    }
    const existingInflight = inflightDefaultsMap.get(cacheKey);
    if (existingInflight) {
      return existingInflight;
    }
  }

  const runWork = async (): Promise<{ executed: boolean; tenantSlug: string }> => {

  // 1. Seed Standard UOMs, Categories & Warehouses (WH-MAIN + WH-DIST) BEFORE 6-Gen COA hierarchy
  // so ensure6GenerationCoaHierarchy immediately provisions glAccountId & costCenterId on both warehouses.
  await ensureDefaultUomsSeeded(db);
  await ensureDefaultCategoriesSeeded(db);
  await ensureDefaultWarehousesSeeded(db);
  const existingWhDist = await db.warehouse.findUnique({ where: { code: "WH-DIST" } });
  if (!existingWhDist) {
    await db.warehouse.create({
      data: {
        code: "WH-DIST",
        nameAr: "مستودع التوزيع والتجزئة",
        nameEn: "Distribution & Retail Warehouse",
        location: "مركز التوزيع التجاري",
        isDefault: false,
        isCustom: false,
        isActive: true,
      },
    });
  }

  // 2. Self-healing 6-Gen COA + Cost Centers (also links WH-MAIN & WH-DIST to GL + CostCenter)
  await ensure6GenerationCoaHierarchy(db);

  // 2. Open current FiscalYear + 12 OPEN AccountingPeriods if missing
  const currentYear = new Date().getUTCFullYear();
  const fyCount = await db.fiscalYear.count();
  if (fyCount === 0) {
    const fyCode = `FY-${currentYear}`;
    const existingFy = await db.fiscalYear.findUnique({ where: { code: fyCode } });
    const fy =
      existingFy ??
      (await db.fiscalYear.create({
        data: {
          code: fyCode,
          nameAr: `السنة المالية ${currentYear}`,
          nameEn: `Fiscal Year ${currentYear}`,
          startDate: new Date(Date.UTC(currentYear, 0, 1, 0, 0, 0, 0)),
          endDate: new Date(Date.UTC(currentYear, 11, 31, 23, 59, 59, 999)),
          status: "OPEN",
        },
      }));
    await ensurePeriodsForYear(currentYear, fy.id, db);
  } else {
    const openFy = await db.fiscalYear.findFirst({
      where: { status: "OPEN" },
      orderBy: { startDate: "desc" },
      select: { id: true, startDate: true },
    });
    if (openFy) {
      const fyYear = openFy.startDate.getUTCFullYear();
      const pCount = await db.accountingPeriod.count({ where: { year: fyYear } });
      if (pCount === 0) {
        await ensurePeriodsForYear(fyYear, openFy.id, db);
      }
    }
  }

  // 3. Currencies, ExchangeRates, CurrencyRates & TaxCodes
  const currencySeeds = [
    { code: "YER", nameAr: "الريال اليمني", nameEn: "Yemeni Rial", symbol: "ر.ي", decimalPlaces: 0, isBaseCurrency: true },
    { code: "SAR", nameAr: "الريال السعودي", nameEn: "Saudi Riyal", symbol: "ر.س", decimalPlaces: 2, isBaseCurrency: false },
    { code: "USD", nameAr: "الدولار الأمريكي", nameEn: "US Dollar", symbol: "$", decimalPlaces: 2, isBaseCurrency: false },
  ];
  const existingCurrs = await db.currency.findMany({ select: { code: true } });
  const currSet = new Set(existingCurrs.map((c) => c.code.toUpperCase()));
  for (const cur of currencySeeds) {
    if (!currSet.has(cur.code)) {
      await db.currency.create({ data: cur });
    }
  }
  const crCount = await db.currencyRate.count();
  if (crCount === 0) {
    await db.currencyRate.createMany({
      data: [
        { currencyCode: "YER", rateToYER: 1 },
        { currencyCode: "SAR", rateToYER: 425 },
        { currencyCode: "USD", rateToYER: 1620 },
      ],
      skipDuplicates: true,
    });
  }
  const erCount = await db.exchangeRate.count();
  if (erCount === 0) {
    await db.exchangeRate.createMany({
      data: [
        { currencyCode: "SAR", buyRate: 424, sellRate: 426, midRate: 425, source: "DEFAULT" },
        { currencyCode: "USD", buyRate: 1615, sellRate: 1625, midRate: 1620, source: "DEFAULT" },
      ],
    });
  }
  await ensureDefaultTaxCodes(db);

  // 4. Default Cash, Bank & E-Wallet TreasuryAccounts (non-destructive)
  const existingTreasuries = await db.treasuryAccount.findMany({
    select: { code: true, accountId: true, isDefaultReceipts: true, isDefaultPayments: true },
  });
  const usedCodes = new Set(existingTreasuries.map((t) => t.code.toUpperCase()));
  const usedAccountIds = new Set(existingTreasuries.map((t) => t.accountId));
  let hasDefReceipts = existingTreasuries.some((t) => t.isDefaultReceipts);
  let hasDefPayments = existingTreasuries.some((t) => t.isDefaultPayments);

  for (const preset of DEFAULT_TREASURY_PRESETS) {
    if (usedCodes.has(preset.code)) continue;
    const acc = await ensureAccountNodeByCode(db, preset.glCode);
    if (!acc || usedAccountIds.has(acc.id)) continue;

    await db.treasuryAccount.create({
      data: {
        code: preset.code,
        name: preset.nameAr,
        nameAr: preset.nameAr,
        nameEn: preset.nameEn,
        type: preset.type,
        providerNameAr: preset.providerNameAr,
        providerNameEn: preset.providerNameEn,
        accountHolderName: "الإدارة المالية",
        accountNumber: preset.accountNumber,
        branchOrAgent: "المركز الرئيسي",
        transferFeePercent: 0,
        dailyLimit: 0,
        isDefaultReceipts: !hasDefReceipts && preset.code === "TR-VAULT-YER",
        isDefaultPayments: !hasDefPayments && preset.code === "TR-VAULT-YER",
        isActive: true,
        accountId: acc.id,
        currency: preset.currency,
        currencyCode: preset.currency,
        balance: 0,
        balanceYER: 0,
      },
    });
    usedCodes.add(preset.code);
    usedAccountIds.add(acc.id);
    if (preset.code === "TR-VAULT-YER") {
      hasDefReceipts = true;
      hasDefPayments = true;
    }
  }

  // 5. Warehouses, UOMs & Categories already ensured & linked to COA/CostCenters in step 1-2 above.

  // 6. Sensible SystemSettings (Control Accounts, Document Sequences, Price Tiers) + Portal Settings
  const sysRow = await db.systemSettings.findUnique({ where: { id: "default" } });
  if (!sysRow) {
    await db.systemSettings.create({
      data: {
        id: "default",
        defaultCurrency: "YER",
        fiscalYearStart: `${currentYear}-01-01`,
        fiscalYearEnd: `${currentYear}-12-31`,
        controlAccountsJson: JSON.stringify(DEFAULT_CONTROL_ACCOUNTS),
        documentSequencesJson: JSON.stringify(DEFAULT_DOCUMENT_SEQUENCES),
        tenantAdminConfigJson: JSON.stringify({ priceTiers: DEFAULT_PRICE_TIERS }),
      },
    });
  } else {
    const patch: Prisma.SystemSettingsUpdateInput = {};
    if (!sysRow.controlAccountsJson || sysRow.controlAccountsJson.trim() === "{}") {
      patch.controlAccountsJson = JSON.stringify(DEFAULT_CONTROL_ACCOUNTS);
    }
    if (!sysRow.documentSequencesJson || sysRow.documentSequencesJson.trim() === "{}") {
      patch.documentSequencesJson = JSON.stringify(DEFAULT_DOCUMENT_SEQUENCES);
    }
    const adminCfg = parseTenantAdminConfigJson(sysRow.tenantAdminConfigJson);
    if (!Array.isArray(adminCfg.priceTiers) || adminCfg.priceTiers.length === 0) {
      patch.tenantAdminConfigJson = JSON.stringify({
        ...adminCfg,
        priceTiers: DEFAULT_PRICE_TIERS,
      });
    }
    if (Object.keys(patch).length > 0) {
      await db.systemSettings.update({ where: { id: "default" }, data: patch });
    }
  }

  await ensureDefaultPortalSettingsRow(db);

  // 7. Reconcile unified catalogue & default stock buckets
  if (reconcileCatalog) {
    await reconcileTenantUnifiedCatalog(db, tenantSlug);
  }

  if (!client) {
    defaultsTtlCache.set(cacheKey, Date.now());
  }

  return { executed: true, tenantSlug };
  };

  if (!client && !opts?.force) {
    const p = runWork().finally(() => {
      inflightDefaultsMap.delete(cacheKey);
    });
    inflightDefaultsMap.set(cacheKey, p);
    return p;
  }

  return runWork();
}
