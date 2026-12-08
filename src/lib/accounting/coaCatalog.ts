export type AccountType = "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE";

export type DocStatus =
  | "DRAFT"
  | "PENDING_APPROVAL"
  | "APPROVED"
  | "POSTED"
  | "PARTIALLY_PAID"
  | "PAID"
  | "VOIDED";

export type UserRole =
  | "SUPER_ADMIN"
  | "PROJECT_MANAGER"
  | "CHIEF_ACCOUNTANT"
  | "FIELD_ACCOUNTANT"
  | "PROCUREMENT_OFFICER"
  | "AUDITOR";

export interface CoaSeedNode {
  code: string;
  nameAr: string;
  nameEn: string;
  level: 1 | 2 | 3 | 4 | 5 | 6;
  type: AccountType;
  isPosting: boolean;
  parentCode: string | null;
}

export const COA_GENERATION_LABELS: Record<
  number,
  { ar: string; en: string; badge: string; role: "SUMMARY" | "POSTING" }
> = {
  1: { ar: "الجيل الأول: الفئة الرئيسية", en: "Gen 1: Main Class", badge: "Gen 1 رئيسي", role: "SUMMARY" },
  2: { ar: "الجيل الثاني: المجموعة الأولية", en: "Gen 2: Primary Group", badge: "Gen 2 مجموعة", role: "SUMMARY" },
  3: { ar: "الجيل الثالث: المجموعة الثانوية", en: "Gen 3: Secondary Group", badge: "Gen 3 فرعي", role: "SUMMARY" },
  4: { ar: "الجيل الرابع: حساب التحكم والمراقبة", en: "Gen 4: Control Account", badge: "Gen 4 رقابي", role: "SUMMARY" },
  5: { ar: "الجيل الخامس: حساب تحليلي فرعي", en: "Gen 5: Analytical Sub-Account", badge: "Gen 5 تحليلي", role: "POSTING" },
  6: { ar: "الجيل السادس: حساب تفصيلي تشغيلي", en: "Gen 6: Operational Posting Leaf", badge: "Gen 6 تشغيلي", role: "POSTING" },
};

/**
 * Standard 6-Generation Chart of Accounts (COA) Architecture for UAS (IFRS / Enterprise ERP Standard):
 * Gen 1 (Main Class) -> Gen 2 (Primary Group) -> Gen 3 (Secondary Group) -> Gen 4 (Control Account) -> Gen 5 (Analytical Account) -> Gen 6 (Operational Posting Leaf)
 * - Generations 1-4 are always summary header accounts (isPosting = false).
 * - Generation 5 accounts are posting leaves by default, or summary headers if branched into Gen 6.
 * - Generation 6 accounts are always posting leaves (isPosting = true).
 */
export const STANDARD_COA_NODES: CoaSeedNode[] = [
  // =========================================================================
  // 100000 ASSETS (الأصول)
  // =========================================================================
  { code: "100000", nameAr: "الأصول", nameEn: "ASSETS", level: 1, type: "ASSET", isPosting: false, parentCode: null },
  { code: "110000", nameAr: "الأصول المتداولة", nameEn: "Current Assets", level: 2, type: "ASSET", isPosting: false, parentCode: "100000" },
  { code: "111000", nameAr: "النقدية وما في حكمها", nameEn: "Cash and Cash Equivalents", level: 3, type: "ASSET", isPosting: false, parentCode: "110000" },
  { code: "111100", nameAr: "الصناديق المركزية", nameEn: "Main Vault & Treasuries", level: 4, type: "ASSET", isPosting: false, parentCode: "111000" },
  { code: "111101", nameAr: "الصندوق الرئيسي - يمني", nameEn: "Central Safe - YER", level: 5, type: "ASSET", isPosting: true, parentCode: "111100" },
  { code: "111102", nameAr: "صندوق الريال السعودي", nameEn: "Central Safe - SAR", level: 5, type: "ASSET", isPosting: true, parentCode: "111100" },
  { code: "111103", nameAr: "صندوق الدولار", nameEn: "Central Safe - USD", level: 5, type: "ASSET", isPosting: true, parentCode: "111100" },
  { code: "111200", nameAr: "البنوك والمحافظ الإلكترونية", nameEn: "Bank Accounts & Electronic Wallets", level: 4, type: "ASSET", isPosting: false, parentCode: "111000" },
  { code: "111201", nameAr: "بنك الكريمي الإسلامي", nameEn: "Kuraimi Islamic Bank", level: 5, type: "ASSET", isPosting: true, parentCode: "111200" },
  { code: "111202", nameAr: "بنك القطيبي", nameEn: "Al-Qutaibi Bank", level: 5, type: "ASSET", isPosting: true, parentCode: "111200" },
  { code: "111203", nameAr: "محفظة فلوسك / جوالي", nameEn: "Floosak / Jawali Wallet", level: 5, type: "ASSET", isPosting: true, parentCode: "111200" },
  { code: "111204", nameAr: "محفظة جيب", nameEn: "Jeeb Electronic Wallet", level: 5, type: "ASSET", isPosting: true, parentCode: "111200" },
  { code: "111300", nameAr: "صناديق العهد النقدية المستديمة", nameEn: "Petty Cash Imprest Funds", level: 4, type: "ASSET", isPosting: false, parentCode: "111000" },
  { code: "111301", nameAr: "عهدة المصروفات النثرية", nameEn: "Petty Cash Imprest Account", level: 5, type: "ASSET", isPosting: true, parentCode: "111300" },
  { code: "111390", nameAr: "صناديق العهد النثرية (حساب رقابي)", nameEn: "Petty Cash Imprest Funds (Control)", level: 5, type: "ASSET", isPosting: false, parentCode: "111300" },

  { code: "112000", nameAr: "العملاء والمدينون", nameEn: "Trade Receivables & Clients", level: 3, type: "ASSET", isPosting: false, parentCode: "110000" },
  { code: "112100", nameAr: "مدينو المشاريع والعملاء", nameEn: "Project Commercial Debtors", level: 4, type: "ASSET", isPosting: false, parentCode: "112000" },
  { code: "112101", nameAr: "حساب العملاء التجاريين العام", nameEn: "General Trade Receivables", level: 5, type: "ASSET", isPosting: true, parentCode: "112100" },
  { code: "112200", nameAr: "مخصص الديون المشكوك في تحصيلها", nameEn: "Allowance for Doubtful Accounts (ECL)", level: 4, type: "ASSET", isPosting: false, parentCode: "112000" },
  { code: "112201", nameAr: "مخصص الخسائر الائتمانية المتوقعة (IFRS 9 ECL)", nameEn: "Allowance for Expected Credit Losses (IFRS 9)", level: 5, type: "ASSET", isPosting: true, parentCode: "112200" },
  { code: "112300", nameAr: "أوراق قبض وشيكات برسم التحصيل", nameEn: "Notes & Post-Dated Cheques Receivable", level: 4, type: "ASSET", isPosting: false, parentCode: "112000" },
  { code: "112301", nameAr: "شيكات آجلة برسم التحصيل (PDC Receivable)", nameEn: "Post-Dated Cheques Receivable", level: 5, type: "ASSET", isPosting: true, parentCode: "112300" },

  { code: "113000", nameAr: "المخزون والبضائع التجارية", nameEn: "Commercial Inventories & Stock", level: 3, type: "ASSET", isPosting: false, parentCode: "110000" },
  { code: "113100", nameAr: "مخزون بضائع الجملة والتجزئة", nameEn: "Bulk & Partial Merchandise Stock", level: 4, type: "ASSET", isPosting: false, parentCode: "113000" },
  { code: "113101", nameAr: "بضائع جملة / كراتين وطرود ممتازة", nameEn: "Bulk Stock - Grade 1 Packages", level: 5, type: "ASSET", isPosting: true, parentCode: "113100" },
  { code: "113102", nameAr: "بضائع تجزئة / وحدات مفردة", nameEn: "Partial / Retail Split Stock", level: 5, type: "ASSET", isPosting: true, parentCode: "113100" },
  { code: "113103", nameAr: "بضائع خام قيد الفرز والتعبئة", nameEn: "Unsorted Inbound Stock", level: 5, type: "ASSET", isPosting: true, parentCode: "113100" },
  { code: "113200", nameAr: "مستلزمات التشغيل والتغليف", nameEn: "Operating Supplies & Consumables", level: 4, type: "ASSET", isPosting: false, parentCode: "113000" },
  { code: "113201", nameAr: "مخزون المواد التشغيلية والمستلزمات", nameEn: "Operating Materials & Supplies Stock", level: 5, type: "ASSET", isPosting: true, parentCode: "113200" },
  { code: "113202", nameAr: "مخزون الوقود والمحروقات", nameEn: "Diesel & Fuel Reserves", level: 5, type: "ASSET", isPosting: true, parentCode: "113200" },
  { code: "113203", nameAr: "أدوات التعبئة والتغليف", nameEn: "Packaging & Crates", level: 5, type: "ASSET", isPosting: true, parentCode: "113200" },
  { code: "113900", nameAr: "مخصص هبوط أسعار المخزون", nameEn: "Allowance for Inventory NRV Decline", level: 4, type: "ASSET", isPosting: false, parentCode: "113000" },
  { code: "113901", nameAr: "مخصص هبوط المخزون لصافي القيمة القابلة للتحقق (IAS 2 NRV)", nameEn: "Inventory NRV Write-Down Allowance (IAS 2)", level: 5, type: "ASSET", isPosting: true, parentCode: "113900" },

  { code: "114000", nameAr: "السلف والمصروفات المدفوعة مقدماً", nameEn: "Advances, Prepayments & Unbilled Work", level: 3, type: "ASSET", isPosting: false, parentCode: "110000" },
  { code: "114100", nameAr: "سلف ومقدمات الموردين", nameEn: "Advance Payments to Suppliers", level: 4, type: "ASSET", isPosting: false, parentCode: "114000" },
  { code: "114101", nameAr: "مقدمات مشتريات الموردين", nameEn: "Vendor Advances - Procurement", level: 5, type: "ASSET", isPosting: true, parentCode: "114100" },
  { code: "114200", nameAr: "سلف وعهد الموظفين والعمال", nameEn: "Employee & Worker Advances", level: 4, type: "ASSET", isPosting: false, parentCode: "114000" },
  { code: "114201", nameAr: "حساب سلف العمال والموظفين", nameEn: "Staff & Worker Advances Ledger", level: 5, type: "ASSET", isPosting: true, parentCode: "114200" },
  { code: "114300", nameAr: "ضرائب مدفوعة مقدماً / ضريبة مدخلات", nameEn: "Prepaid Taxes & Input VAT", level: 4, type: "ASSET", isPosting: false, parentCode: "114000" },
  { code: "114301", nameAr: "ضريبة القيمة المضافة - مدخلات (دائنة للاسترداد)", nameEn: "VAT Input / Tax Receivable", level: 5, type: "ASSET", isPosting: true, parentCode: "114300" },
  { code: "114400", nameAr: "ضرائب الاستقطاع المستحقة لنا", nameEn: "Withholding Taxes Receivable", level: 4, type: "ASSET", isPosting: false, parentCode: "114000" },
  { code: "114401", nameAr: "ضريبة استقطاع من المنبع لدى العملاء", nameEn: "Withholding Tax Receivable", level: 5, type: "ASSET", isPosting: true, parentCode: "114400" },
  { code: "115000", nameAr: "حسابات الشركات الشقيقة والتابعة - مدين", nameEn: "Intercompany Receivables", level: 3, type: "ASSET", isPosting: false, parentCode: "110000" },
  { code: "115100", nameAr: "ذمم الشركات التابعة والشقيقة", nameEn: "Due From Related Entities", level: 4, type: "ASSET", isPosting: false, parentCode: "115000" },
  { code: "115101", nameAr: "جاري الشركات الشقيقة والتابعة - مدين", nameEn: "Due From Intercompany Entities", level: 5, type: "ASSET", isPosting: true, parentCode: "115100" },

  { code: "120000", nameAr: "الأصول غير المتداولة", nameEn: "Non-Current Assets", level: 2, type: "ASSET", isPosting: false, parentCode: "100000" },
  { code: "121000", nameAr: "العقارات والمستودعات والمعدات", nameEn: "Property, Warehouses & Equipment", level: 3, type: "ASSET", isPosting: false, parentCode: "120000" },
  { code: "121100", nameAr: "الأراضي والمستودعات والفروع", nameEn: "Land, Warehouses & Commercial Branches", level: 4, type: "ASSET", isPosting: false, parentCode: "121000" },
  { code: "121101", nameAr: "الأراضي والمباني والمستودعات", nameEn: "Commercial Facilities & Warehouses", level: 5, type: "ASSET", isPosting: true, parentCode: "121100" },
  { code: "121200", nameAr: "منظومات الطاقة والمعدات التشغيلية", nameEn: "Power Systems & Operational Equipment", level: 4, type: "ASSET", isPosting: false, parentCode: "121000" },
  { code: "121201", nameAr: "منظومات الطاقة والمعدات والآليات", nameEn: "Solar Power & Handling Systems", level: 5, type: "ASSET", isPosting: true, parentCode: "121200" },
  { code: "121300", nameAr: "وسائل النقل وأسطول التوزيع", nameEn: "Vehicles & Distribution Fleet", level: 4, type: "ASSET", isPosting: false, parentCode: "121000" },
  { code: "121301", nameAr: "شاحنات ومركبات التوزيع التجاري", nameEn: "Commercial Delivery Vehicles", level: 5, type: "ASSET", isPosting: true, parentCode: "121300" },
  { code: "122000", nameAr: "مجمع إهلاك الأصول الثابتة", nameEn: "Accumulated Depreciation", level: 3, type: "ASSET", isPosting: false, parentCode: "120000" },
  { code: "122100", nameAr: "مجمع إهلاك المباني والمعدات والأسطول", nameEn: "Accumulated Depr. - Facilities, Equipment & Fleet", level: 4, type: "ASSET", isPosting: false, parentCode: "122000" },
  { code: "122101", nameAr: "حساب مجمع إهلاك الأصول الثابتة", nameEn: "Accumulated Depreciation - Fixed Assets", level: 5, type: "ASSET", isPosting: true, parentCode: "122100" },

  // =========================================================================
  // 200000 LIABILITIES (الالتزامات)
  // =========================================================================
  { code: "200000", nameAr: "الالتزامات", nameEn: "LIABILITIES", level: 1, type: "LIABILITY", isPosting: false, parentCode: null },
  { code: "210000", nameAr: "الالتزامات المتداولة", nameEn: "Current Liabilities", level: 2, type: "LIABILITY", isPosting: false, parentCode: "200000" },
  { code: "211000", nameAr: "الموردون والدائنون التجاريون", nameEn: "Trade Payables & Vendors", level: 3, type: "LIABILITY", isPosting: false, parentCode: "210000" },
  { code: "211100", nameAr: "ذمم موردي المشتريات", nameEn: "Procurement Vendors Payable", level: 4, type: "LIABILITY", isPosting: false, parentCode: "211000" },
  { code: "211101", nameAr: "حساب الموردين التجاريين العام", nameEn: "General Trade Vendors Payable", level: 5, type: "LIABILITY", isPosting: true, parentCode: "211100" },
  { code: "211200", nameAr: "أوراق دفع وشيكات آجلة الدفع", nameEn: "Notes & Post-Dated Cheques Payable", level: 4, type: "LIABILITY", isPosting: false, parentCode: "211000" },
  { code: "211201", nameAr: "شيكات آجلة الدفع للموردين (PDC Payable)", nameEn: "Post-Dated Cheques Payable", level: 5, type: "LIABILITY", isPosting: true, parentCode: "211200" },

  { code: "212000", nameAr: "أجور العمال المستحقة", nameEn: "Accrued Worker Wages & Benefits", level: 3, type: "LIABILITY", isPosting: false, parentCode: "210000" },
  { code: "212100", nameAr: "مستحقات العمالة والتشغيل اليومي", nameEn: "Operational & Daily Labor Payables", level: 4, type: "LIABILITY", isPosting: false, parentCode: "212000" },
  { code: "212101", nameAr: "حساب مستحقات العمالة اليومية العام", nameEn: "General Daily Labor Payables", level: 5, type: "LIABILITY", isPosting: true, parentCode: "212100" },
  { code: "212200", nameAr: "مستحقات رواتب وأجور الموظفين", nameEn: "Accrued Employee Salaries", level: 4, type: "LIABILITY", isPosting: false, parentCode: "212000" },
  { code: "212201", nameAr: "رواتب وأجور الموظفين المستحقة", nameEn: "Accrued Employee Salaries Payable", level: 5, type: "LIABILITY", isPosting: true, parentCode: "212200" },
  { code: "212300", nameAr: "مخصص الإجازات السنوية للموظفين", nameEn: "Accrued Employee Leave Provision", level: 4, type: "LIABILITY", isPosting: false, parentCode: "212000" },
  { code: "212301", nameAr: "مخصص ومستحقات الإجازات السنوية", nameEn: "Accrued Annual Leave Payable", level: 5, type: "LIABILITY", isPosting: true, parentCode: "212300" },

  { code: "213000", nameAr: "تأمينات ومقدمات العملاء", nameEn: "Unearned Revenue & Customer Deposits", level: 3, type: "LIABILITY", isPosting: false, parentCode: "210000" },
  { code: "213100", nameAr: "دفعات مقدمة من العملاء", nameEn: "Client Advances & Pre-orders", level: 4, type: "LIABILITY", isPosting: false, parentCode: "213000" },
  { code: "213101", nameAr: "دفعات عملاء تحت الحساب", nameEn: "Client Pre-order Deposits", level: 5, type: "LIABILITY", isPosting: true, parentCode: "213100" },
  { code: "213200", nameAr: "إيرادات اشتراكات وعقود مؤجلة (IFRS 15)", nameEn: "Deferred Contract & Subscription Revenue", level: 4, type: "LIABILITY", isPosting: false, parentCode: "213000" },
  { code: "213201", nameAr: "إيرادات اشتراكات مؤجلة - التزامات عقود (IFRS 15)", nameEn: "Deferred SaaS Subscription Revenue (IFRS 15)", level: 5, type: "LIABILITY", isPosting: true, parentCode: "213200" },
  { code: "214000", nameAr: "الضرائب والزكاة المستحقة", nameEn: "Taxes & Statutory Payables", level: 3, type: "LIABILITY", isPosting: false, parentCode: "210000" },
  { code: "214100", nameAr: "ضريبة القيمة المضافة والمستقطعات", nameEn: "VAT Output & Tax Payables", level: 4, type: "LIABILITY", isPosting: false, parentCode: "214000" },
  { code: "214101", nameAr: "ضريبة القيمة المضافة المستحقة", nameEn: "VAT Output / Taxes Payable", level: 5, type: "LIABILITY", isPosting: true, parentCode: "214100" },
  { code: "214200", nameAr: "ضرائب الاستقطاع من المنبع المستحقة", nameEn: "Withholding Taxes Payable", level: 4, type: "LIABILITY", isPosting: false, parentCode: "214000" },
  { code: "214201", nameAr: "ضريبة الاستقطاع من المنبع المستحقة (WHT)", nameEn: "Withholding Tax Payable", level: 5, type: "LIABILITY", isPosting: true, parentCode: "214200" },
  { code: "215000", nameAr: "التزامات الاستلام والمشتريات المعلقة", nameEn: "Accrued Goods Received & Clearing", level: 3, type: "LIABILITY", isPosting: false, parentCode: "210000" },
  { code: "215100", nameAr: "وسيط استلام البضائع غير المفوترة (GRN/IR)", nameEn: "GRN / IR Accrued Purchases", level: 4, type: "LIABILITY", isPosting: false, parentCode: "215000" },
  { code: "215101", nameAr: "حساب وسيط استلام البضائع (GRN/IR Clearing)", nameEn: "GRN/IR Clearing Account", level: 5, type: "LIABILITY", isPosting: true, parentCode: "215100" },
  { code: "215200", nameAr: "وسيط توزيع تكاليف الاستيراد والشحن", nameEn: "Landed Cost Clearing Control", level: 4, type: "LIABILITY", isPosting: false, parentCode: "215000" },
  { code: "215201", nameAr: "وسيط تكاليف الشحن والجمارك الموزعة (Landed Cost Clearing)", nameEn: "Landed Cost Clearing Account", level: 5, type: "LIABILITY", isPosting: true, parentCode: "215200" },
  { code: "216000", nameAr: "حسابات الشركات الشقيقة والتابعة - دائن", nameEn: "Intercompany Payables", level: 3, type: "LIABILITY", isPosting: false, parentCode: "210000" },
  { code: "216100", nameAr: "ذمم دائنة للشركات التابعة والشقيقة", nameEn: "Due To Related Entities", level: 4, type: "LIABILITY", isPosting: false, parentCode: "216000" },
  { code: "216101", nameAr: "جاري الشركات الشقيقة والتابعة - دائن", nameEn: "Due To Intercompany Entities", level: 5, type: "LIABILITY", isPosting: true, parentCode: "216100" },

  { code: "220000", nameAr: "الالتزامات غير المتداولة", nameEn: "Non-Current Liabilities", level: 2, type: "LIABILITY", isPosting: false, parentCode: "200000" },
  { code: "221000", nameAr: "مخصصات ومنافع نهاية الخدمة (IAS 19)", nameEn: "Employee End-of-Service Benefits (IAS 19)", level: 3, type: "LIABILITY", isPosting: false, parentCode: "220000" },
  { code: "221100", nameAr: "التزام مكافأة نهاية الخدمة للموظفين", nameEn: "EOSB Liability Control", level: 4, type: "LIABILITY", isPosting: false, parentCode: "221000" },
  { code: "221101", nameAr: "مخصص مكافأة نهاية الخدمة للموظفين (IAS 19 EOSB)", nameEn: "Employee End-of-Service Indemnity Provision (IAS 19)", level: 5, type: "LIABILITY", isPosting: true, parentCode: "221100" },

  // =========================================================================
  // 300000 EQUITY (حقوق الملكية)
  // =========================================================================
  { code: "300000", nameAr: "حقوق الملكية", nameEn: "EQUITY", level: 1, type: "EQUITY", isPosting: false, parentCode: null },
  { code: "310000", nameAr: "رأس المال والاحتياطيات", nameEn: "Capital & Retained Reserves", level: 2, type: "EQUITY", isPosting: false, parentCode: "300000" },
  { code: "311000", nameAr: "رأس مال الملاك والشركاء", nameEn: "Owner Capital Accounts", level: 3, type: "EQUITY", isPosting: false, parentCode: "310000" },
  { code: "311100", nameAr: "رأس المال المدفوع", nameEn: "Paid-In Capital", level: 4, type: "EQUITY", isPosting: false, parentCode: "311000" },
  { code: "311101", nameAr: "رأس المال المدفوع للمؤسسة", nameEn: "Paid-In Enterprise Capital", level: 5, type: "EQUITY", isPosting: true, parentCode: "311100" },

  { code: "312000", nameAr: "الأرباح المبقاة / المحتجزة", nameEn: "Retained Earnings", level: 3, type: "EQUITY", isPosting: false, parentCode: "310000" },
  { code: "312100", nameAr: "الأرباح المحتجزة المرحلة", nameEn: "Accumulated Retained Earnings", level: 4, type: "EQUITY", isPosting: false, parentCode: "312000" },
  { code: "312101", nameAr: "حساب الأرباح المبقاة", nameEn: "Retained Earnings Ledger", level: 5, type: "EQUITY", isPosting: true, parentCode: "312100" },

  { code: "313000", nameAr: "صافي نتائج العام المالي الجاري", nameEn: "Current Year Net Operating Result", level: 3, type: "EQUITY", isPosting: false, parentCode: "310000" },
  { code: "313100", nameAr: "نتيجة العام المالي الجاري", nameEn: "Current Fiscal Year Result", level: 4, type: "EQUITY", isPosting: false, parentCode: "313000" },
  { code: "313101", nameAr: "ملخص أرباح وخسائر العام", nameEn: "Current Year Profit/Loss Summary", level: 5, type: "EQUITY", isPosting: true, parentCode: "313100" },
  { code: "314000", nameAr: "احتياطي ترجمة العملات الأجنبية", nameEn: "Foreign Currency Translation Reserve", level: 3, type: "EQUITY", isPosting: false, parentCode: "310000" },
  { code: "314100", nameAr: "فروق ترجمة القوائم المجمعة", nameEn: "Cumulative Translation Adjustment (CTA)", level: 4, type: "EQUITY", isPosting: false, parentCode: "314000" },
  { code: "314101", nameAr: "احتياطي فروق ترجمة العملات الأجنبية (CTA)", nameEn: "Foreign Currency Translation Reserve (CTA)", level: 5, type: "EQUITY", isPosting: true, parentCode: "314100" },
  { code: "315000", nameAr: "حقوق الملكية غير المسيطرة", nameEn: "Non-Controlling Interest Reserve", level: 3, type: "EQUITY", isPosting: false, parentCode: "310000" },
  { code: "315100", nameAr: "حصة الأقلية في الشركات التابعة", nameEn: "Minority / Non-Controlling Interest", level: 4, type: "EQUITY", isPosting: false, parentCode: "315000" },
  { code: "315101", nameAr: "حقوق الملكية غير المسيطرة (NCI)", nameEn: "Non-Controlling Interest (NCI)", level: 5, type: "EQUITY", isPosting: true, parentCode: "315100" },

  // =========================================================================
  // 400000 REVENUE (الإيرادات)
  // =========================================================================
  { code: "400000", nameAr: "الإيرادات", nameEn: "REVENUE", level: 1, type: "REVENUE", isPosting: false, parentCode: null },
  { code: "410000", nameAr: "إيرادات النشاط والمبيعات", nameEn: "Operating Revenue & Sales", level: 2, type: "REVENUE", isPosting: false, parentCode: "400000" },
  { code: "411000", nameAr: "مبيعات البضائع الجملة والتجزئة", nameEn: "Bulk & Partial Goods Sales", level: 3, type: "REVENUE", isPosting: false, parentCode: "410000" },
  { code: "411100", nameAr: "إيرادات مبيعات الجملة الرئيسية", nameEn: "Primary Bulk Sales", level: 4, type: "REVENUE", isPosting: false, parentCode: "411000" },
  { code: "411101", nameAr: "إيراد مبيعات الجملة والبضائع الرئيسية", nameEn: "Primary Bulk Goods Sales Revenue", level: 5, type: "REVENUE", isPosting: true, parentCode: "411100" },
  { code: "411200", nameAr: "إيرادات مبيعات التجزئة والفروع", nameEn: "Partial & Branch Sales", level: 4, type: "REVENUE", isPosting: false, parentCode: "411000" },
  { code: "411201", nameAr: "إيراد مبيعات التجزئة وكسر الوحدة", nameEn: "Partial / Split-Unit Sales Revenue", level: 5, type: "REVENUE", isPosting: true, parentCode: "411200" },
  { code: "411300", nameAr: "إيرادات عقود التوريد التجارية", nameEn: "Commercial Supply Contract Sales", level: 4, type: "REVENUE", isPosting: false, parentCode: "411000" },
  { code: "411301", nameAr: "إيرادات عقود التوريد والمواسم", nameEn: "Supply Contract Sales Revenue", level: 5, type: "REVENUE", isPosting: true, parentCode: "411300" },
  { code: "411400", nameAr: "مردودات ومسموحات المبيعات", nameEn: "Sales Returns & Allowances", level: 4, type: "REVENUE", isPosting: false, parentCode: "411000" },
  { code: "411401", nameAr: "مردودات ومسموحات المبيعات (إشعارات دائنة)", nameEn: "Sales Returns & Credit Notes", level: 5, type: "REVENUE", isPosting: true, parentCode: "411400" },

  { code: "412000", nameAr: "إيرادات الخدمات اللوجستية والتوزيع", nameEn: "Logistics & Commercial Services", level: 3, type: "REVENUE", isPosting: false, parentCode: "410000" },
  { code: "412100", nameAr: "خدمات النقل والتغليف والتوزيع", nameEn: "Freight & Packaging Services", level: 4, type: "REVENUE", isPosting: false, parentCode: "412000" },
  { code: "412101", nameAr: "إيرادات خدمات الشحن والتجهيز التجاري", nameEn: "Commercial Dispatch & Packaging Revenue", level: 5, type: "REVENUE", isPosting: true, parentCode: "412100" },
  { code: "413000", nameAr: "إيرادات المنصة والاشتراكات السحابية", nameEn: "SaaS & Platform Subscription Revenue", level: 3, type: "REVENUE", isPosting: false, parentCode: "410000" },
  { code: "413100", nameAr: "إيرادات التراخيص والاشتراكات المحققة (IFRS 15)", nameEn: "Recognized SaaS Subscription Revenue", level: 4, type: "REVENUE", isPosting: false, parentCode: "413000" },
  { code: "413101", nameAr: "إيرادات الاشتراكات السحابية والبرمجيات", nameEn: "SaaS Subscription Revenue", level: 5, type: "REVENUE", isPosting: true, parentCode: "413100" },

  { code: "420000", nameAr: "الإيرادات الأخرى وفروق العملات", nameEn: "Other Income & FX Gains", level: 2, type: "REVENUE", isPosting: false, parentCode: "400000" },
  { code: "421000", nameAr: "أرباح فروق أسعار الصرف", nameEn: "Foreign Exchange Gains", level: 3, type: "REVENUE", isPosting: false, parentCode: "420000" },
  { code: "421100", nameAr: "فروق العملة الدائنة", nameEn: "FX Gain Accounts", level: 4, type: "REVENUE", isPosting: false, parentCode: "421000" },
  { code: "421101", nameAr: "أرباح فروق عملة محققة", nameEn: "Realized FX Gain", level: 5, type: "REVENUE", isPosting: true, parentCode: "421100" },
  { code: "421102", nameAr: "أرباح فروق عملة غير محققة (إعادة التقييم)", nameEn: "Unrealized FX Gain", level: 5, type: "REVENUE", isPosting: true, parentCode: "421100" },
  { code: "422000", nameAr: "أرباح رأسمالية واستبعاد أصول", nameEn: "Capital Gains & Asset Disposals", level: 3, type: "REVENUE", isPosting: false, parentCode: "420000" },
  { code: "422100", nameAr: "أرباح بيع واستبعاد الأصول الثابتة", nameEn: "Gain on Disposal of Fixed Assets", level: 4, type: "REVENUE", isPosting: false, parentCode: "422000" },
  { code: "422101", nameAr: "أرباح استبعاد الأصول الثابتة", nameEn: "Gain on Fixed Asset Disposal", level: 5, type: "REVENUE", isPosting: true, parentCode: "422100" },
  { code: "423000", nameAr: "فوائد بنكية وفوائض الصناديق", nameEn: "Bank Interest & Cash Overages", level: 3, type: "REVENUE", isPosting: false, parentCode: "420000" },
  { code: "423100", nameAr: "إيرادات فوائد بنكية وفوائض الجرد النقدي", nameEn: "Interest & Cash Overage Income", level: 4, type: "REVENUE", isPosting: false, parentCode: "423000" },
  { code: "423101", nameAr: "إيرادات فوائد وعوائد بنكية", nameEn: "Bank Interest & Return Income", level: 5, type: "REVENUE", isPosting: true, parentCode: "423100" },
  { code: "423102", nameAr: "إيرادات فائض جرد الصندوق ونقاط البيع", nameEn: "Cash Drawer & POS Overage Income", level: 5, type: "REVENUE", isPosting: true, parentCode: "423100" },
  { code: "424000", nameAr: "استرداد ديون معدومة وإيرادات تشغيلية أخرى", nameEn: "Bad Debt Recoveries & Other Income", level: 3, type: "REVENUE", isPosting: false, parentCode: "420000" },
  { code: "424100", nameAr: "تحصيلات الديون المعدومة المستردة", nameEn: "Bad Debt Recovery Income", level: 4, type: "REVENUE", isPosting: false, parentCode: "424000" },
  { code: "424101", nameAr: "إيرادات ديون معدومة مستردة", nameEn: "Bad Debt Recovery Income", level: 5, type: "REVENUE", isPosting: true, parentCode: "424100" },

  // =========================================================================
  // 500000 EXPENSES & COSTS (المصروفات والتكاليف)
  // =========================================================================
  { code: "500000", nameAr: "المصروفات والتكاليف", nameEn: "EXPENSES & COSTS", level: 1, type: "EXPENSE", isPosting: false, parentCode: null },
  { code: "510000", nameAr: "تكلفة البضاعة المباعة والتشغيل المباشر", nameEn: "Cost of Goods Sold & Direct Trade Costs", level: 2, type: "EXPENSE", isPosting: false, parentCode: "500000" },
  { code: "511000", nameAr: "أجور المناولة والتجهيز المباشر", nameEn: "Direct Handling & Warehouse Labor", level: 3, type: "EXPENSE", isPosting: false, parentCode: "510000" },
  { code: "511100", nameAr: "أجور العمالة والتعبئة اليومية", nameEn: "Daily Handling & Packing Wages", level: 4, type: "EXPENSE", isPosting: false, parentCode: "511000" },
  { code: "511101", nameAr: "مصروف أجور العمالة المباشرة", nameEn: "Direct Operational Labor Expense", level: 5, type: "EXPENSE", isPosting: true, parentCode: "511100" },

  { code: "512000", nameAr: "تكاليف المشتريات والمواد المستهلكة", nameEn: "Direct Procurement & Consumables Cost", level: 3, type: "EXPENSE", isPosting: false, parentCode: "510000" },
  { code: "512100", nameAr: "المستلزمات والمواد المستهلكة", nameEn: "Operational Materials Consumed", level: 4, type: "EXPENSE", isPosting: false, parentCode: "512000" },
  { code: "512101", nameAr: "مصروف المواد ومستلزمات التجهيز المباشرة", nameEn: "Direct Operational Supplies Expense", level: 5, type: "EXPENSE", isPosting: true, parentCode: "512100" },
  { code: "512200", nameAr: "تكلفة البضاعة والمخزون المباع (COGS)", nameEn: "Cost of Goods Sold - Inventory", level: 4, type: "EXPENSE", isPosting: false, parentCode: "512000" },
  { code: "512201", nameAr: "تكلفة البضاعة والمبيعات المخزنية (COGS)", nameEn: "Cost of Inventory Sold", level: 5, type: "EXPENSE", isPosting: true, parentCode: "512200" },
  { code: "512300", nameAr: "فروق جرد وتلف المخزون", nameEn: "Inventory Shrinkage & Adjustment", level: 4, type: "EXPENSE", isPosting: false, parentCode: "512000" },
  { code: "512301", nameAr: "فروق التسوية الجردية والتلف المخزني", nameEn: "Inventory Adjustment & Shrinkage Expense", level: 5, type: "EXPENSE", isPosting: true, parentCode: "512300" },
  { code: "512400", nameAr: "خسائر هبوط قيمة المخزون (IAS 2 NRV)", nameEn: "Inventory NRV Write-Down Expense", level: 4, type: "EXPENSE", isPosting: false, parentCode: "512000" },
  { code: "512401", nameAr: "مصروف هبوط أسعار المخزون (IAS 2 NRV)", nameEn: "Inventory NRV Write-Down / Reversal Expense", level: 5, type: "EXPENSE", isPosting: true, parentCode: "512400" },

  { code: "520000", nameAr: "المصروفات التشغيلية والتوزيع", nameEn: "Operating & Distribution Expenses", level: 2, type: "EXPENSE", isPosting: false, parentCode: "500000" },
  { code: "521000", nameAr: "وقود ومحروقات وطاقة", nameEn: "Fuel, Diesel & Power", level: 3, type: "EXPENSE", isPosting: false, parentCode: "520000" },
  { code: "521100", nameAr: "وقود أسطول التوزيع والمولدات", nameEn: "Fleet & Generator Fuel", level: 4, type: "EXPENSE", isPosting: false, parentCode: "521000" },
  { code: "521101", nameAr: "مصروف الديزل والوقود", nameEn: "Diesel & Fuel Expense", level: 5, type: "EXPENSE", isPosting: true, parentCode: "521100" },

  { code: "522000", nameAr: "وجبات وإعاشة العمال", nameEn: "Worker Meals & Catering", level: 3, type: "EXPENSE", isPosting: false, parentCode: "520000" },
  { code: "522100", nameAr: "إعاشة ووجبات طاقم التشغيل", nameEn: "Staff & Crew Provisions", level: 4, type: "EXPENSE", isPosting: false, parentCode: "522000" },
  { code: "522101", nameAr: "مصروف الوجبات والمواد الغذائية", nameEn: "Worker Meals & Provisions Expense", level: 5, type: "EXPENSE", isPosting: true, parentCode: "522100" },

  { code: "523000", nameAr: "أجور النقل والتوزيع والشحن", nameEn: "Transport, Dispatch & Cartage", level: 3, type: "EXPENSE", isPosting: false, parentCode: "520000" },
  { code: "523100", nameAr: "نقل البضائع وتكاليف التوصيل", nameEn: "Logistics & Outbound Delivery", level: 4, type: "EXPENSE", isPosting: false, parentCode: "523000" },
  { code: "523101", nameAr: "مصروف النقل والتوريد", nameEn: "Transport & Cartage Expense", level: 5, type: "EXPENSE", isPosting: true, parentCode: "523100" },

  { code: "524000", nameAr: "صيانة المستودعات والمعدات", nameEn: "Warehouse Maintenance & Equipment", level: 3, type: "EXPENSE", isPosting: false, parentCode: "520000" },
  { code: "524100", nameAr: "صيانة وتشغيل المستودعات والأسطول", nameEn: "Warehouse & Fleet Maintenance", level: 4, type: "EXPENSE", isPosting: false, parentCode: "524000" },
  { code: "524101", nameAr: "مصروف الصيانة والمصروفات الأخرى", nameEn: "Maintenance & Miscellaneous Operating Expense", level: 5, type: "EXPENSE", isPosting: true, parentCode: "524100" },

  { code: "530000", nameAr: "المصروفات الإدارية والعمومية", nameEn: "Administrative & General Expenses", level: 2, type: "EXPENSE", isPosting: false, parentCode: "500000" },
  { code: "531000", nameAr: "مصروفات إدارية ومراجعة", nameEn: "Office, Audit & Governance Expenses", level: 3, type: "EXPENSE", isPosting: false, parentCode: "530000" },
  { code: "531100", nameAr: "مصروفات إدارية عامة", nameEn: "General Admin Expenses", level: 4, type: "EXPENSE", isPosting: false, parentCode: "531000" },
  { code: "531101", nameAr: "مصروفات إدارية وعمومية", nameEn: "General & Administrative Expense", level: 5, type: "EXPENSE", isPosting: true, parentCode: "531100" },
  { code: "531102", nameAr: "مصاريف التأسيس والتراخيص الحكومية", nameEn: "Licensing & Regulatory Setup Expenses", level: 5, type: "EXPENSE", isPosting: false, parentCode: "531100" },
  { code: "53110201", nameAr: "رسوم السجل التجاري والتراخيص السنوية", nameEn: "Commercial Registration & Annual License Fees", level: 6, type: "EXPENSE", isPosting: true, parentCode: "531102" },
  { code: "531200", nameAr: "عمولات ورسوم البنوك والمحافظ", nameEn: "Bank & Wallet Transfer Fees", level: 4, type: "EXPENSE", isPosting: false, parentCode: "531000" },
  { code: "531201", nameAr: "رسوم التحويلات البنكية والإلكترونية", nameEn: "Remittance & Wallet Transfer Fees", level: 5, type: "EXPENSE", isPosting: true, parentCode: "531200" },
  { code: "531300", nameAr: "عجز وفروق الجرد النقدي", nameEn: "Cash Drawer & Imprest Shortages", level: 4, type: "EXPENSE", isPosting: false, parentCode: "531000" },
  { code: "531301", nameAr: "مصروف عجز الصندوق ونقاط البيع والعهد", nameEn: "Cash Over/Short Expense", level: 5, type: "EXPENSE", isPosting: true, parentCode: "531300" },
  { code: "532000", nameAr: "خسائر وفروق تقييم العملات الأجنبية", nameEn: "Foreign Exchange Losses & Rounding", level: 3, type: "EXPENSE", isPosting: false, parentCode: "530000" },
  { code: "532100", nameAr: "فروق العملة المدينة", nameEn: "FX Loss & Rounding Accounts", level: 4, type: "EXPENSE", isPosting: false, parentCode: "532000" },
  { code: "532101", nameAr: "خسائر فروق عملة محققة", nameEn: "Realized FX Loss", level: 5, type: "EXPENSE", isPosting: true, parentCode: "532100" },
  { code: "532102", nameAr: "خسائر فروق عملة غير محققة (إعادة التقييم)", nameEn: "Unrealized FX Loss", level: 5, type: "EXPENSE", isPosting: true, parentCode: "532100" },
  { code: "532103", nameAr: "فروق تقريب العملات الأجنبية", nameEn: "FX Rounding Adjustment", level: 5, type: "EXPENSE", isPosting: true, parentCode: "532100" },
  { code: "533000", nameAr: "مصروفات الإهلاك والاستهلاك", nameEn: "Depreciation & Amortization", level: 3, type: "EXPENSE", isPosting: false, parentCode: "530000" },
  { code: "533100", nameAr: "إهلاك المستودعات والمعدات والأسطول", nameEn: "Depreciation - Warehouses, Equipment & Fleet", level: 4, type: "EXPENSE", isPosting: false, parentCode: "533000" },
  { code: "533101", nameAr: "مصروف إهلاك الأصول الثابتة", nameEn: "Fixed Assets Depreciation Expense", level: 5, type: "EXPENSE", isPosting: true, parentCode: "533100" },
  { code: "534000", nameAr: "خسائر استبعاد وانخفاض الأصول", nameEn: "Asset Disposal & Impairment Losses", level: 3, type: "EXPENSE", isPosting: false, parentCode: "530000" },
  { code: "534100", nameAr: "خسائر بيع واستبعاد الأصول الثابتة", nameEn: "Loss on Disposal of Fixed Assets", level: 4, type: "EXPENSE", isPosting: false, parentCode: "534000" },
  { code: "534101", nameAr: "خسائر استبعاد الأصول الثابتة", nameEn: "Loss on Fixed Asset Disposal", level: 5, type: "EXPENSE", isPosting: true, parentCode: "534100" },
  { code: "534200", nameAr: "خسائر الائتمان والديون المشكوك فيها (IFRS 9)", nameEn: "Bad Debt & Expected Credit Loss Expense", level: 4, type: "EXPENSE", isPosting: false, parentCode: "534000" },
  { code: "534201", nameAr: "مصروف الديون المشكوك في تحصيلها والمعدومة (IFRS 9 ECL)", nameEn: "Bad Debt & ECL Impairment Expense", level: 5, type: "EXPENSE", isPosting: true, parentCode: "534200" },
  { code: "535000", nameAr: "مصاريف الموظفين والرواتب والمنافع (IAS 19)", nameEn: "Staff Payroll, Leave & EOSB Expenses", level: 3, type: "EXPENSE", isPosting: false, parentCode: "530000" },
  { code: "535100", nameAr: "رواتب وبدلات الموظفين الإداريين والتنفيذيين", nameEn: "Salaried Payroll & Allowances", level: 4, type: "EXPENSE", isPosting: false, parentCode: "535000" },
  { code: "535101", nameAr: "رواتب وبدلات الموظفين", nameEn: "Employee Salaries & Allowances Expense", level: 5, type: "EXPENSE", isPosting: true, parentCode: "535100" },
  { code: "535200", nameAr: "تكلفة الإجازات السنوية المستحقة", nameEn: "Paid Leave Accrual Expense", level: 4, type: "EXPENSE", isPosting: false, parentCode: "535000" },
  { code: "535201", nameAr: "مصروف الإجازات السنوية المستحقة", nameEn: "Employee Annual Leave Expense", level: 5, type: "EXPENSE", isPosting: true, parentCode: "535200" },
  { code: "535300", nameAr: "تكلفة مكافأة نهاية الخدمة (IAS 19)", nameEn: "End-of-Service Indemnity Expense", level: 4, type: "EXPENSE", isPosting: false, parentCode: "535000" },
  { code: "535301", nameAr: "مصروف مكافأة نهاية الخدمة (IAS 19 EOSB)", nameEn: "Employee EOSB Indemnity Expense (IAS 19)", level: 5, type: "EXPENSE", isPosting: true, parentCode: "535300" },
];

export function mapExpenseCategoryToCoaCode(category: string): string {
  switch (category.trim()) {
    case "وقود/محروقات":
      return "521101";
    case "وجبات غذائية":
    case "مواد غذائية":
      return "522101";
    case "أجور نقل":
      return "523101";
    default:
      return "524101";
  }
}

export function mapProjectIdToSalesRevenueCode(projectCodeOrId?: string | null): string {
  if (!projectCodeOrId) return "411101";
  if (projectCodeOrId === "p2" || projectCodeOrId === "PRJ-002") return "411201";
  if (projectCodeOrId === "p3" || projectCodeOrId === "PRJ-003") return "411301";
  return "411101";
}

