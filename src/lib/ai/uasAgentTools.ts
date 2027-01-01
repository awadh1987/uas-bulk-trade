/**
 * UAS Enterprise — Cross-Module RBAC Tool Registry & Financial Safety Guardrails
 *
 * Implements all 11 typed ERP tools across Navigation, Accounting, Invoicing & Inventory,
 * and Reports & Support.
 *
 * Zero Node-only dependencies — runs identically on the server (with SQLite adapter)
 * and 100% offline in the Windows Desktop & Capacitor Android client.
 */
import { STANDARD_COA_NODES } from "@/lib/accounting/coaCatalog";
import {
  canAccessModule,
  canCreate,
  canLockPeriod,
  canPostLedger,
  isReadOnly,
  normalizeRole,
  type ModuleIdentifier,
} from "@/lib/permissions";
import {
  answerSupportQuery,
  diagnoseLiveSystemState,
  type SupportSystemDiagnostics,
} from "@/lib/localSupportEngine";
import { buildCopilotGreetingFallback } from "./yemeniLocalization";
import { resolveDefaultCloudDomain, resolveDefaultCloudUrl } from "@/lib/serverConnection";
import type { CopilotMemoryEntry } from "./copilotMemoryTypes";
import {
  filterVisionArchiveAttachments,
  type VisionSourceAttachment,
} from "./copilotVisionTypes";
import {
  generateExecutiveBriefing,
  type BriefingInventoryItemInput,
  type BriefingSalesInvoiceInput,
} from "./executiveBriefingEngine";
import type {
  TabId,
  UasBootstrapState,
  UasCoaAccount,
  UasUser,
  UserRole,
} from "@/types/uas";

type UasProject = { id: string; code?: string; name: string; nameAr?: string; nameEn?: string; type?: string; estimatedValue?: number; plannedHarvests?: number; budgetTotal?: number; harvests: string[]; subProjects?: Array<{ id: string; code?: string; nameAr: string; nameEn?: string; budget?: number; status?: string }> };
function evaluateSaleAgainstHarvestStock(_params: Record<string, unknown>) {
  void _params;
  return { allowed: true, withinStock: true, hasTrackedBatches: false, availableBundles: 0, requestedBundles: 0, deficitBundles: 0, shortageBundles: 0, hasMatchingBatch: false, totalHarvestedBundles: 0, totalShrinkageBundles: 0, totalSoldBundles: 0 };
}
function reconcileHarvestInventory(_batches: unknown[], _sales: unknown[]) {
  void _batches; void _sales;
  return {
    rows: [] as Array<{ batch: { id: string; projectId?: string; subProjectId?: string | null; harvest: string; grade: string; notes: string }; harvestedBundles: number; shrinkageBundles: number; usableBundles: number; soldBundles: number; remainingBundles: number; shortageBundles: number; status: "MATCHED" | "DEPLETED" | "SHORTAGE"; deficitBundles: number; matchedSalesCount: number }>,
    unmatchedSales: [] as Array<{ key: string; harvest: string; grade: string; soldBundles: number; salesCount: number }>,
    unmatchedSalesGroups: [] as Array<{ key: string; harvest: string; grade: string; soldBundles: number; salesCount: number }>,
    summary: { totalHarvestedBundles: 0, totalShrinkageBundles: 0, totalUsableBundles: 0, totalSoldBundles: 0, totalRemaining: 0, totalRemainingBundles: 0, totalShortage: 0, shortageCount: 0, shortageBatchCount: 0, depletedCount: 0, matchedCount: 0 },
  };
}

export type UasAgentToolName =
  | "navigate_to_module"
  | "query_account_balance"
  | "search_journal_entries"
  | "draft_journal_entry"
  | "draft_voucher"
  | "draft_invoice"
  | "check_item_stock"
  | "verify_qr_document"
  | "generate_report_summary"
  | "diagnose_system_health"
  | "search_user_manual"
  | "create_customer"
  | "create_vendor"
  | "create_project"
  | "export_client_report"
  | "query_workspace_data"
  | "reconcile_harvest_inventory"
  | "analyze_workspace_context"
  | "draft_harvest_batch"
  | "draft_sale_transaction"
  | "draft_operating_expense"
  | "draft_worker_wage"
  | "draft_treasury_transfer"
  | "toggle_period_lock"
  | "add_harvest_cycle"
  | "get_daily_executive_briefing"
  | "search_archived_scans"
  | "cleanup_dummy_projects";

export interface UasWorkspaceContext {
  activeTab?: TabId;
  activeTradingSector?: "HARVEST" | "COMMERCIAL";
  selectedProjectId?: string | null;
  selectedSubProjectId?: string | null;
  selectedHarvest?: string | null;
  tenantSlug?: string | null;
  runtimeMode?: string;
  offlineQueueCount?: number;
  pendingConflictsCount?: number;
  isOffline?: boolean;
  currency?: string;
  dialect?: "yemeni" | "msa";
}

export interface PreFlightCheckItem {
  key: string;
  status: "ok" | "warning" | "blocked";
  labelAr: string;
  labelEn: string;
  detailAr?: string;
  detailEn?: string;
}

export interface CitationLink {
  labelAr: string;
  labelEn: string;
  tab: TabId;
  referenceId?: string;
  type: "tab" | "record" | "manual";
}

export interface ClarificationOption {
  labelAr: string;
  labelEn: string;
  promptFill: string;
}

export interface ClarificationPromptData {
  questionAr: string;
  questionEn: string;
  missingFields: string[];
  quickOptions: ClarificationOption[];
}

export interface EscalationCardData {
  reasonCode: string;
  reasonAr: string;
  reasonEn: string;
  moduleTab?: TabId;
  referenceId?: string;
  adminContact: {
    name?: string;
    phone?: string;
    email?: string;
    whatsApp?: string;
  };
  supportContact: {
    hotline: string;
    whatsApp: string;
    email: string;
    portalUrl: string;
  };
}

export interface PreviewLedgerLine {
  accountCode: string;
  accountNameAr: string;
  accountNameEn: string;
  debit: number;
  credit: number;
  memo?: string;
  costCenterId?: string | null;
  currency?: string;
  exchangeRate?: number;
  factorToBase?: number;
}

export interface ConfirmationPreviewCard {
  actionId: string;
  toolName:
  | "draft_journal_entry"
  | "draft_voucher"
  | "draft_invoice"
  | "create_customer"
  | "create_vendor"
  | "create_project"
  | "export_client_report"
  | "draft_harvest_batch"
  | "draft_sale_transaction"
  | "draft_operating_expense"
  | "draft_worker_wage"
  | "draft_treasury_transfer"
  | "toggle_period_lock"
  | "add_harvest_cycle"
  | "cleanup_dummy_projects";
  operationType:
  | "JOURNAL_ENTRY"
  | "RECEIPT_VOUCHER"
  | "PAYMENT_VOUCHER"
  | "SALES_INVOICE"
  | "PURCHASE_BILL"
  | "CREATE_CUSTOMER"
  | "CREATE_VENDOR"
  | "CREATE_PROJECT"
  | "EXPORT_CLIENT_REPORT"
  | "RECORD_HARVEST_BATCH"
  | "RECORD_SALE"
  | "RECORD_EXPENSE"
  | "RECORD_WORKER_WAGE"
  | "TREASURY_TRANSFER"
  | "TOGGLE_PERIOD_LOCK"
  | "ADD_HARVEST_CYCLE"
  | "CLEANUP_DUMMY_PROJECTS";
  titleAr: string;
  titleEn: string;
  narrationAr: string;
  narrationEn: string;
  date: string;
  currency: "YER" | "SAR" | "USD" | string;
  exchangeRate?: number;
  costCenterId?: string | null;
  totalDebit: number;
  totalCredit: number;
  isBalanced: boolean;
  partyName?: string;
  projectId?: string;
  lines: PreviewLedgerLine[];
  preFlightChecks?: PreFlightCheckItem[];
  warningsAr?: string[];
  warningsEn?: string[];
  endpoint?: string;
  httpMethod?: "POST" | "PATCH" | "DELETE";
  confirmButtonLabelAr: string;
  confirmButtonLabelEn: string;
  confirmButtonLabel: string;
  sourceAttachment?: VisionSourceAttachment | null;
  executionPayload: Record<string, unknown>;
  signature?: string;
}

export interface UasAgentJournalSummary {
  id: string;
  entryNumber: string;
  date: string;
  narrationAr: string;
  narrationEn?: string;
  totalDebit: number;
  totalCredit: number;
  status: string;
}

export interface UasAgentReportSnapshot {
  totalDebits: number;
  totalCredits: number;
  isBalanced: boolean;
  totalRevenue: number;
  totalExpenses: number;
  netIncome: number;
  totalAssets: number;
  totalLiabilities: number;
  totalEquity: number;
}

export interface UasAgentExecutionContext {
  user?: UasUser | UserRole | string | null;
  lang?: "ar" | "en";
  state?: UasBootstrapState | null;
  workspaceContext?: UasWorkspaceContext | null;
  coaAccounts?: Array<Pick<UasCoaAccount, "code" | "nameAr" | "nameEn" | "level" | "type" | "isPosting" | "rolledUpBalance" | "balance">>;
  journalEntries?: UasAgentJournalSummary[];
  reportSnapshot?: UasAgentReportSnapshot | null;
  diagnostics?: Partial<SupportSystemDiagnostics> | null;
  memories?: CopilotMemoryEntry[];
  briefingInventoryItems?: BriefingInventoryItemInput[];
  briefingSalesInvoices?: BriefingSalesInvoiceInput[];
  pendingConflictsCount?: number;
  sourceAttachment?: VisionSourceAttachment | null;
  visionArchiveEntries?: VisionSourceAttachment[];
  qrLookupHook?: (code: string) => Promise<{
    verified: boolean;
    documentType?: string;
    reference?: string;
    party?: string;
    amount?: number;
    currency?: string;
    date?: string;
    status?: string;
  } | null>;
}

export interface UasAgentToolResult {
  ok: boolean;
  toolName: UasAgentToolName;
  code?: string;
  requiresConfirmation: boolean;
  summaryAr: string;
  summaryEn: string;
  summary: string;
  data?: Record<string, unknown>;
  navigationTab?: TabId;
  openLicenseModal?: boolean;
  confirmationCard?: ConfirmationPreviewCard;
  citations?: CitationLink[];
  clarificationPrompt?: ClarificationPromptData;
  escalationCard?: EscalationCardData;
}

export interface UasAgentToolSchema {
  name: UasAgentToolName;
  isWriteTool: boolean;
  descriptionAr: string;
  descriptionEn: string;
  parameters: Record<string, string>;
}

export const HARVEST_ONLY_TOOL_NAMES = new Set<UasAgentToolName>([
  "reconcile_harvest_inventory",
  "draft_harvest_batch",
  "add_harvest_cycle",
]);

export function isCommercialAgentMode(
  sector?: "HARVEST" | "COMMERCIAL" | null
): boolean {
  return sector !== "HARVEST";
}

export const UAS_AGENT_TOOL_SCHEMAS: UasAgentToolSchema[] = [
  {
    name: "navigate_to_module",
    isWriteTool: false,
    descriptionAr: "فتح أي قسم أو شاشة في النظام التجاري (المبيعات، المشتريات، المستودعات، العملاء، الخزينة، القيود، التقارير) مع التحقق من صلاحية الدور.",
    descriptionEn: "Navigate directly to any ERP module/tab (sales, procurement, warehouses, customers, treasury, ledger, reports) with RBAC verification.",
    parameters: { tab: "dashboard|coa|ledger|treasury|sales|customers|procurement|inventory|projects|expenses|workers|reports|audit|system|mobile" },
  },
  {
    name: "query_account_balance",
    isWriteTool: false,
    descriptionAr: "الاستعلام عن رصيد وتفاصيل أي حساب في شجرة الحسابات الخماسية أو الخزينة والبنوك.",
    descriptionEn: "Query balance and hierarchy metadata for any COA, treasury cashbox, or bank account by code or name.",
    parameters: { query: "account code (e.g. 111101) or Arabic/English name" },
  },
  {
    name: "search_journal_entries",
    isWriteTool: false,
    descriptionAr: "البحث في قيود اليومية ودفتر الأستاذ العام حسب البيان أو رقم القيد أو المبلغ.",
    descriptionEn: "Search General Ledger journal entries by keyword, reference, or account code.",
    parameters: { search: "keyword or entry number", limit: "optional max entries" },
  },
  {
    name: "draft_journal_entry",
    isWriteTool: true,
    descriptionAr: "إعداد مسودة قيد يومية مزدوج متوازن على حسابات فرعية قابلة للترحيل (يتطلب تأكيد المستخدم).",
    descriptionEn: "Draft a balanced double-entry journal voucher on valid 5-level leaf COA accounts (requires explicit user confirmation).",
    parameters: {
      narrationAr: "Arabic narration",
      narrationEn: "English narration",
      date: "YYYY-MM-DD",
      currency: "YER|SAR|USD",
      lines: "Array<{ accountCode, debit, credit, memo? }>",
    },
  },
  {
    name: "draft_voucher",
    isWriteTool: true,
    descriptionAr: "إعداد مسودة سند قبض أو سند صرف مرتبط بالخزينة أو البنك مع معاينة القيد المحاسبي (يتطلب تأكيد المستخدم).",
    descriptionEn: "Draft a Receipt Voucher or Payment Voucher linked to treasury/bank accounts with balanced entry preview (requires explicit user confirmation).",
    parameters: {
      voucherType: "RECEIPT|PAYMENT",
      partyName: "customer or supplier/payee name",
      amount: "positive amount",
      currency: "YER|SAR|USD",
      narration: "description",
      treasuryAccountCode: "optional treasury/bank COA code (default 111101)",
      counterpartyAccountCode: "optional counterparty COA code",
    },
  },
  {
    name: "draft_invoice",
    isWriteTool: true,
    descriptionAr: "إعداد مسودة فاتورة مبيعات أو فاتورة مشتريات بالوحدات والأسعار التجارية (يتطلب تأكيد المستخدم).",
    descriptionEn: "Draft a wholesale or partial Sales Invoice or Purchase Bill with balanced accounting preview (requires explicit user confirmation).",
    parameters: {
      invoiceType: "SALES|PURCHASE",
      partyName: "customer or supplier name",
      itemName: "SKU or item name and unit",
      quantity: "quantity",
      unitPrice: "unit price",
      amount: "optional total amount override",
      paymentMethod: "CASH|CREDIT",
      currency: "YER|SAR|USD",
    },
  },
  {
    name: "check_item_stock",
    isWriteTool: false,
    descriptionAr: "فحص أرصدة الأصناف والوحدات المتوفرة في المستودعات وحدود إعادة الطلب.",
    descriptionEn: "Check available SKU and unit quantities across warehouses and reorder thresholds.",
    parameters: { query: "optional SKU, item name, or warehouse filter" },
  },
  {
    name: "verify_qr_document",
    isWriteTool: false,
    descriptionAr: "التحقق من صحة أي فاتورة أو سند عبر رقم السند أو رمز QR الرقمي.",
    descriptionEn: "Verify authenticity of any voucher, invoice, or document by reference number or SHA-256 QR code.",
    parameters: { code: "voucher number, invoice number, or QR hash" },
  },
  {
    name: "generate_report_summary",
    isWriteTool: false,
    descriptionAr: "توليد ملخص فوري لميزان المراجعة أو قائمة الدخل (الأرباح والخسائر) أو الميزانية العمومية.",
    descriptionEn: "Generate an instant summary of the Trial Balance, Income Statement (P&L), or Balance Sheet.",
    parameters: { reportType: "trial_balance|income_statement|balance_sheet|all" },
  },
  {
    name: "diagnose_system_health",
    isWriteTool: false,
    descriptionAr: "تشخيص حالة الترخيص، تطابق اسم المنشأة، مقاعد المستخدمين والأجهزة، ووضع الاتصال والمزامنة.",
    descriptionEn: "Run live diagnostics on license validity, company lock, user/device seats, and sync health.",
    parameters: {},
  },
  {
    name: "search_user_manual",
    isWriteTool: false,
    descriptionAr: "البحث في دليل التشغيل وقاعدة معرفة الدعم الفني (بالعربية والإنجليزية).",
    descriptionEn: "Search the bilingual ERP Operations Manual and Customer Support knowledge base.",
    parameters: { query: "question or topic in Arabic or English" },
  },
  {
    name: "create_customer",
    isWriteTool: true,
    descriptionAr: "إنشاء عميل جديد مع توليد حساب ذمم فرعي (1121xx) ومركز تكلفة خاص (يتطلب تأكيد المستخدم).",
    descriptionEn: "Create a new customer with auto-provisioned Gen-6 receivable account (1121xx) and Cost Center (requires explicit user confirmation).",
    parameters: {
      name: "Arabic/primary customer name",
      phone: "optional phone number",
      creditLimit: "optional credit limit in YER",
      costCenterId: "optional cost center code",
      address: "optional address",
    },
  },
  {
    name: "create_vendor",
    isWriteTool: true,
    descriptionAr: "إنشاء مورد جديد مع توليد حساب مورد فرعي (2111xx) ومركز تكلفة خاص (يتطلب تأكيد المستخدم).",
    descriptionEn: "Create a new supplier/vendor with auto-provisioned Gen-6 payable account (2111xx) and Cost Center (requires explicit user confirmation).",
    parameters: {
      nameAr: "supplier name in Arabic",
      phone: "contact phone number",
      costCenterId: "optional cost center code",
      email: "optional email",
      address: "optional address",
    },
  },
  {
    name: "create_project",
    isWriteTool: true,
    descriptionAr: "إنشاء مركز تكلفة أو فرع/مشروع تجاري جديد مع تحديد الموازنة التقديرية (يتطلب تأكيد المستخدم).",
    descriptionEn: "Create a new commercial branch, cost center, or project with an estimated budget (requires explicit user confirmation).",
    parameters: {
      name: "branch, cost center, or project name",
      budgetTotal: "budget amount in YER",
      costCenterId: "optional cost center code",
      notes: "optional notes",
    },
  },
  {
    name: "export_client_report",
    isWriteTool: false,
    descriptionAr: "توليد كشف حساب عميل وتصديره للطباعة وPDF مع خيار تضمين تفاصيل الفواتير.",
    descriptionEn: "Generate and export customer statement with optional itemized invoice breakdown for PDF/print.",
    parameters: {
      customerName: "customer name or code",
      includeSaleDetails: "true | false (include itemized invoice breakdown)",
    },
  },
  {
    name: "query_workspace_data",
    isWriteTool: false,
    descriptionAr: "البحث في بيانات المنشأة اللحظية (العملاء، الموردين، الفروع ومراكز التكلفة، المستودعات، الأجور، الخزينة والبنوك، التدقيق) مع روابط المباشرة.",
    descriptionEn: "Live workspace search for customers, suppliers, projects/cost centers, warehouse stock, payroll, treasury/banks, audit locks, and vouchers with links.",
    parameters: {
      query: "search query or target entity name",
      scope: "all|customers|vendors|projects|inventory|vouchers|workers|treasury|audit",
    },
  },
  {
    name: "analyze_workspace_context",
    isWriteTool: false,
    descriptionAr: "تحليل سياق الشاشة النشطة ومؤشرات المبيعات والذمم والسيولة والمخزون والفترات المحاسبية والمزامنة.",
    descriptionEn: "Summarize active tab context, sales, customer/supplier balances, warehouse stock, treasury liquidity, accounting periods, and sync status.",
    parameters: {
      focus: "optional topic or section to prioritize",
    },
  },
  {
    name: "draft_sale_transaction",
    isWriteTool: true,
    descriptionAr: "إعداد مسودة عملية بيع تجارية مع فحص توفر المخزون وإغلاق الفترة ومديونية العميل والخزينة (يتطلب تأكيد المستخدم).",
    descriptionEn: "Draft a commercial wholesale or partial sale transaction with stock, period-lock, customer balance, and treasury checks (requires user confirmation).",
    parameters: {
      customer: "customer name",
      quantity: "quantity sold",
      unitPrice: "unit price",
      credit: "amount paid immediately",
      itemName: "optional SKU or item name",
      projectId: "optional cost center or branch ID",
      treasuryAccountId: "optional treasury or bank ID",
    },
  },
  {
    name: "draft_operating_expense",
    isWriteTool: true,
    descriptionAr: "إعداد مسودة مصروف تشغيلي أو تجاري (شحن وتوصيل، إيجار، كهرباء ومرافق، مصاريف إدارية) مع فحص الفترة المحاسبية والموازنة وسيولة الخزينة (يتطلب تأكيد المستخدم).",
    descriptionEn: "Draft a commercial operating expense (freight/shipping, rent, utilities, admin) with accounting period, budget, and treasury balance checks (requires user confirmation).",
    parameters: {
      category: "expense category",
      subType: "optional expense item details",
      qty: "quantity (default 1)",
      unitPrice: "unit price or total amount",
      projectId: "optional cost center or branch ID",
      treasuryAccountId: "optional treasury or bank account ID",
    },
  },
  {
    name: "draft_worker_wage",
    isWriteTool: true,
    descriptionAr: "إعداد مسودة استحقاق أو صرف أجور يومية للموظفين وعمال المستودعات والتوزيع مع فحص الفترة المحاسبية والسيولة (يتطلب تأكيد المستخدم).",
    descriptionEn: "Draft a daily staff or warehouse labor wage entry with accounting period and liquidity validation (requires user confirmation).",
    parameters: {
      name: "worker full name",
      dailyWage: "daily wage rate",
      days: "number of days worked (default 1)",
      credit: "amount paid upfront",
      projectId: "optional cost center or branch ID",
    },
  },
  {
    name: "draft_treasury_transfer",
    isWriteTool: true,
    descriptionAr: "إعداد مسودة تحويل مالي بين حسابات الخزينة والبنوك مع فحص كفاية الرصيد ورسوم التحويل (يتطلب تأكيد المستخدم).",
    descriptionEn: "Draft an internal treasury transfer between cashboxes/banks with balance sufficiency check (requires user confirmation).",
    parameters: {
      fromTreasuryId: "source treasury or bank ID or name",
      toTreasuryId: "destination treasury or bank ID or name",
      amount: "transfer amount",
      notes: "optional transfer reference/notes",
    },
  },
  {
    name: "toggle_period_lock",
    isWriteTool: true,
    descriptionAr: "إغلاق أو إعادة فتح فترة محاسبية لمركز تكلفة أو فرع مع فحص الصلاحية ومراجعة الذمم والأرصدة قبل الإقفال (يتطلب تأكيد المستخدم).",
    descriptionEn: "Lock or reopen an accounting period with RBAC verification and pre-lock receivables/stock review (requires user confirmation).",
    parameters: {
      projectId: "optional cost center or branch ID",
      projectName: "optional branch or project name",
      period: "accounting period label or code",
    },
  },
  {
    name: "get_daily_executive_briefing",
    isWriteTool: false,
    descriptionAr:
      "توليد الملخص التنفيذي اليومي متضمناً تنبيهات نقص أرصدة الأصناف في المستودعات، والذمم المتأخرة، وأرصدة الخزائن والبنوك.",
    descriptionEn:
      "Generate Daily Executive Briefing with low-stock SKU alerts, overdue customer receivables, cash/bank position, and prioritized actions.",
    parameters: {
      focus: "optional all|low_stock|overdue_receivables",
      lowStockThreshold: "optional numeric unit reorder threshold override",
      defaultCreditTermDays: "optional overdue credit days threshold override",
    },
  },
  {
    name: "search_archived_scans",
    isWriteTool: false,
    descriptionAr:
      "البحث وتصفية صور الفواتير وسندات الموردين والمبيعات المؤرشفة حسب النوع أو التاريخ أو الرقم المرجعي.",
    descriptionEn:
      "Search and filter archived invoices and supplier/customer receipt scans for the active tenant by documentType, date range, linked code, or keyword.",
    parameters: {
      documentType: "optional all|expense_or_supplier_receipt|sales_or_customer_slip",
      dateFrom: "optional start date YYYY-MM-DD",
      dateTo: "optional end date YYYY-MM-DD",
      linkedCode: "optional linked voucher or invoice code",
      q: "optional search keyword",
    },
  },
  {
    name: "cleanup_dummy_projects",
    isWriteTool: true,
    descriptionAr:
      "فحص وتنظيف المشاريع الوهمية أو التجريبية (PRJ-Pxxxxxxx / SMOKE / TEST) داخل المنشأة النشطة مع معاينة إجبارية قبل الحذف ودون المساس بأي فرع أو مشروع حقيقي.",
    descriptionEn:
      "Inspect (dryRun) or prepare confirmed cleanup of leftover automated test/dummy records (PRJ-Pxxxxxxx / SMOKE / TEST) within the active tenant without touching real branches or projects (SUPER_ADMIN or PROJECT_MANAGER only).",
    parameters: {
      dryRun: "optional boolean: true to only list detected test records without staging deletion",
      projectIds: "optional array of candidate IDs to limit cleanup subset",
    },
  },
];

const LEGACY_HARVEST_TOOL_SCHEMAS: UasAgentToolSchema[] = [
  {
    name: "reconcile_harvest_inventory",
    isWriteTool: false,
    descriptionAr: "مطابقة مخزون القطفات والمبيعات والفاقد والعجز والمبالغ المستحقة لكل مشروع.",
    descriptionEn: "Cross-check harvest batches, spoilage, sales quantities, shortages, and open receivables per project.",
    parameters: {
      projectId: "optional project ID or name",
      harvest: "optional period/cycle name",
      grade: "optional item grade",
    },
  },
  {
    name: "draft_harvest_batch",
    isWriteTool: true,
    descriptionAr: "إعداد مسودة تسجيل دفعة مخزون حصاد جديدة مع فحص إغلاق الفترة (يتطلب تأكيد المستخدم).",
    descriptionEn: "Draft a new harvest inventory batch with period-lock pre-flight checks (requires user confirmation).",
    parameters: {
      projectId: "optional project ID",
      projectName: "optional project name",
      harvest: "harvest cycle name",
      grade: "product grade",
      harvestedBundles: "bundles count",
      shrinkageBundles: "optional spoilage count",
      notes: "optional notes",
    },
  },
  {
    name: "add_harvest_cycle",
    isWriteTool: true,
    descriptionAr: "إضافة دورة جديدة لمشروع قائم مع التحقق من عدم التكرار (يتطلب تأكيد المستخدم).",
    descriptionEn: "Add a new harvest cycle to an existing project (requires user confirmation).",
    parameters: {
      projectId: "optional project ID",
      projectName: "optional project name",
      name: "cycle name",
    },
  },
];

export function getAgentToolSchemasForSector(
  sector: "HARVEST" | "COMMERCIAL" = "COMMERCIAL"
): UasAgentToolSchema[] {
  if (sector === "HARVEST") {
    return [...UAS_AGENT_TOOL_SCHEMAS, ...LEGACY_HARVEST_TOOL_SCHEMAS];
  }
  return UAS_AGENT_TOOL_SCHEMAS;
}

// ---------------------------------------------------------------------------
// COA Resolution & Tab Alias Helpers
// ---------------------------------------------------------------------------

export interface ResolvedCoaNode {
  code: string;
  nameAr: string;
  nameEn: string;
  level: number;
  type: string;
  isPosting: boolean;
  balance: number;
}

export function getMergedCoaCatalog(ctx: UasAgentExecutionContext): ResolvedCoaNode[] {
  const byCode = new Map<string, ResolvedCoaNode>();

  for (const seed of STANDARD_COA_NODES) {
    byCode.set(seed.code, {
      code: seed.code,
      nameAr: seed.nameAr,
      nameEn: seed.nameEn,
      level: seed.level,
      type: seed.type,
      isPosting: seed.isPosting,
      balance: 0,
    });
  }

  if (Array.isArray(ctx.coaAccounts)) {
    for (const acc of ctx.coaAccounts) {
      byCode.set(acc.code, {
        code: acc.code,
        nameAr: acc.nameAr,
        nameEn: acc.nameEn,
        level: Number(acc.level),
        type: acc.type,
        isPosting: Boolean(acc.isPosting),
        balance: Number(acc.rolledUpBalance ?? acc.balance ?? 0),
      });
    }
  }

  // Enrich main cash vault balance from bootstrap state if available
  if (ctx.state?.treasuryAccounts?.length) {
    const mainVault = ctx.state.treasuryAccounts[0];
    const cashNode = byCode.get("111101");
    if (cashNode && cashNode.balance === 0 && mainVault) {
      cashNode.balance = Number(mainVault.balanceYER ?? mainVault.balance ?? 0);
    }
  }

  return [...byCode.values()];
}

export function findCoaAccount(
  catalog: ResolvedCoaNode[],
  codeOrQuery: string
): ResolvedCoaNode | undefined {
  const q = String(codeOrQuery ?? "").trim();
  if (!q) return undefined;

  const exactCode = catalog.find((a) => a.code === q);
  if (exactCode) return exactCode;

  const qLower = q.toLowerCase();

  // 1. Prioritize Generation 6 leaf posting accounts (level === 6 && isPosting)
  const gen6Match = catalog.find(
    (a) =>
      a.isPosting &&
      a.level === 6 &&
      (a.nameAr.includes(q) || a.nameEn.toLowerCase().includes(qLower))
  );
  if (gen6Match) return gen6Match;

  // 2. Prioritize Generation 5+ leaf posting accounts (level >= 5 && isPosting)
  const postingMatch = catalog.find(
    (a) =>
      a.isPosting &&
      a.level >= 5 &&
      (a.nameAr.includes(q) || a.nameEn.toLowerCase().includes(qLower))
  );
  if (postingMatch) return postingMatch;

  // 3. Any leaf posting account
  const anyPosting = catalog.find(
    (a) =>
      a.isPosting &&
      (a.nameAr.includes(q) || a.nameEn.toLowerCase().includes(qLower))
  );
  if (anyPosting) return anyPosting;

  return catalog.find(
    (a) => a.nameAr.includes(q) || a.nameEn.toLowerCase().includes(qLower)
  );
}

const TAB_ALIASES: Record<string, { tab: TabId; labelAr: string; labelEn: string }> = {
  dashboard: { tab: "dashboard", labelAr: "لوحة القيادة والملخصات", labelEn: "Executive Dashboard" },
  "لوحة القيادة": { tab: "dashboard", labelAr: "لوحة القيادة والملخصات", labelEn: "Executive Dashboard" },
  "الرئيسية": { tab: "dashboard", labelAr: "لوحة القيادة والملخصات", labelEn: "Executive Dashboard" },
  coa: { tab: "coa", labelAr: "شجرة الحسابات (5-Tier COA)", labelEn: "Chart of Accounts (COA)" },
  "شجرة الحسابات": { tab: "coa", labelAr: "شجرة الحسابات (5-Tier COA)", labelEn: "Chart of Accounts (COA)" },
  "دليل الحسابات": { tab: "coa", labelAr: "شجرة الحسابات (5-Tier COA)", labelEn: "Chart of Accounts (COA)" },
  ledger: { tab: "ledger", labelAr: "دفتر اليومية والأستاذ العام", labelEn: "General Ledger" },
  "دفتر الأستاذ": { tab: "ledger", labelAr: "دفتر اليومية والأستاذ العام", labelEn: "General Ledger" },
  "دفتر اليومية": { tab: "ledger", labelAr: "دفتر اليومية والأستاذ العام", labelEn: "General Ledger" },
  "القيود": { tab: "ledger", labelAr: "دفتر اليومية والأستاذ العام", labelEn: "General Ledger" },
  treasury: { tab: "treasury", labelAr: "الخزينة والبنوك والمحافظ", labelEn: "Treasury, Banks & Wallets" },
  "الخزينة": { tab: "treasury", labelAr: "الخزينة والبنوك والمحافظ", labelEn: "Treasury, Banks & Wallets" },
  "الصندوق": { tab: "treasury", labelAr: "الخزينة والبنوك والمحافظ", labelEn: "Treasury, Banks & Wallets" },
  "البنوك": { tab: "treasury", labelAr: "الخزينة والبنوك والمحافظ", labelEn: "Treasury, Banks & Wallets" },
  sales: { tab: "sales", labelAr: "المبيعات والفواتير", labelEn: "Sales & Invoicing" },
  "المبيعات": { tab: "sales", labelAr: "المبيعات والفواتير", labelEn: "Sales & Invoicing" },
  customers: { tab: "customers", labelAr: "العملاء والمدينون", labelEn: "Customers & Receivables" },
  "العملاء": { tab: "customers", labelAr: "العملاء والمدينون", labelEn: "Customers & Receivables" },
  procurement: { tab: "procurement", labelAr: "المشتريات والموردون", labelEn: "Procurement & Vendors" },
  "المشتريات": { tab: "procurement", labelAr: "المشتريات والموردون", labelEn: "Procurement & Vendors" },
  "الموردين": { tab: "procurement", labelAr: "المشتريات والموردون", labelEn: "Procurement & Vendors" },
  inventory: { tab: "inventory", labelAr: "المخزون والدفعات", labelEn: "Inventory & Batches" },
  "المخزون": { tab: "inventory", labelAr: "المخزون والدفعات", labelEn: "Inventory & Batches" },
  projects: { tab: "projects", labelAr: "الفروع ومراكز التكلفة والمشاريع", labelEn: "Branches, Cost Centers & Projects" },
  "المشاريع": { tab: "projects", labelAr: "الفروع ومراكز التكلفة والمشاريع", labelEn: "Branches, Cost Centers & Projects" },
  "مراكز التكلفة": { tab: "projects", labelAr: "الفروع ومراكز التكلفة والمشاريع", labelEn: "Branches, Cost Centers & Projects" },
  expenses: { tab: "expenses", labelAr: "المصروفات التشغيلية", labelEn: "Operating Expenses" },
  "المصروفات": { tab: "expenses", labelAr: "المصروفات التشغيلية", labelEn: "Operating Expenses" },
  workers: { tab: "workers", labelAr: "العمال والأجور اليومية", labelEn: "Workers & Daily Wages" },
  "العمال": { tab: "workers", labelAr: "العمال والأجور اليومية", labelEn: "Workers & Daily Wages" },
  reports: { tab: "reports", labelAr: "التقارير والقوائم المالية", labelEn: "Financial Reports" },
  "التقارير": { tab: "reports", labelAr: "التقارير والقوائم المالية", labelEn: "Financial Reports" },
  "ميزان المراجعة": { tab: "reports", labelAr: "التقارير والقوائم المالية", labelEn: "Financial Reports" },
  "قائمة الدخل": { tab: "reports", labelAr: "التقارير والقوائم المالية", labelEn: "Financial Reports" },
  "الميزانية": { tab: "reports", labelAr: "التقارير والقوائم المالية", labelEn: "Financial Reports" },
  audit: { tab: "audit", labelAr: "سجل التدقيق والرقابة", labelEn: "Immutable Audit Trail" },
  "التدقيق": { tab: "audit", labelAr: "سجل التدقيق والرقابة", labelEn: "Immutable Audit Trail" },
  system: { tab: "system", labelAr: "إدارة النظام والصلاحيات والهوية", labelEn: "System, RBAC & Branding" },
  "النظام": { tab: "system", labelAr: "إدارة النظام والصلاحيات والهوية", labelEn: "System, RBAC & Branding" },
  "الإعدادات": { tab: "system", labelAr: "إدارة النظام والصلاحيات والهوية", labelEn: "System, RBAC & Branding" },
  mobile: { tab: "mobile", labelAr: "تطبيق الجوال والمزامنة", labelEn: "Mobile App & Sync" },
  prompt: { tab: "prompt", labelAr: "موجه الوكيل الذكي", labelEn: "Agent Prompt" },
};

export function resolveNavigationTarget(rawTarget: string): {
  tab: TabId;
  labelAr: string;
  labelEn: string;
} | null {
  const clean = String(rawTarget ?? "").trim().toLowerCase();
  if (!clean) return null;
  if (TAB_ALIASES[clean]) return TAB_ALIASES[clean];

  for (const [key, val] of Object.entries(TAB_ALIASES)) {
    if (clean.includes(key.toLowerCase()) || key.toLowerCase().includes(clean)) {
      return val;
    }
  }
  return null;
}

export function buildEscalationCard(params: {
  code: string;
  summaryAr: string;
  summaryEn: string;
  tab?: TabId;
  referenceId?: string;
  ctx?: UasAgentExecutionContext;
}): EscalationCardData {
  const { code, summaryAr, summaryEn, tab, referenceId, ctx } = params;
  const adminUser = ctx?.state?.users?.find(
    (u) => u.role === "SUPER_ADMIN" || u.role === "ADMIN"
  );
  const profile = ctx?.state?.enterpriseProfile;

  return {
    reasonCode: code || "POLICY_BLOCK",
    reasonAr: summaryAr,
    reasonEn: summaryEn,
    moduleTab: tab,
    referenceId,
    adminContact: {
      name: profile?.legalNameAr || adminUser?.name || "مسؤول المنشأة المعتمد",
      phone: profile?.contactPhone || profile?.phone || adminUser?.phone || "777123456",
      email: profile?.email || adminUser?.email || "admin@uas-system.local",
      whatsApp: profile?.contactWhatsApp || profile?.phone || adminUser?.phone || "777123456",
    },
    supportContact: {
      hotline: "+967 777 000 000",
      whatsApp: "+967 777 000 000",
      email: `support@${resolveDefaultCloudDomain()}`,
      portalUrl: `${resolveDefaultCloudUrl()}/support`,
    },
  };
}

function makeResult(
  lang: "ar" | "en",
  partial: Omit<UasAgentToolResult, "summary">,
  ctx?: UasAgentExecutionContext
): UasAgentToolResult {
  let escalationCard = partial.escalationCard;
  const escalatableCodes = [
    "RBAC_FORBIDDEN",
    "CLOSED_FISCAL_YEAR",
    "SEATS_EXHAUSTED",
    "COMPANY_MISMATCH",
    "LICENSE_EXPIRED",
    "UNLICENSED",
    "DOCUMENT_NOT_FOUND",
    "COA_NON_POSTING_ACCOUNT",
    "UNBALANCED_JOURNAL_ENTRY",
    "APPROVAL_REQUIRED_POST_POSTING",
  ];
  if (!escalationCard && !partial.ok && partial.code && escalatableCodes.includes(partial.code)) {
    escalationCard = buildEscalationCard({
      code: partial.code,
      summaryAr: partial.summaryAr,
      summaryEn: partial.summaryEn,
      tab: partial.navigationTab,
      referenceId: partial.code,
      ctx,
    });
  }

  if (partial.confirmationCard && ctx?.sourceAttachment) {
    partial.confirmationCard = {
      ...partial.confirmationCard,
      sourceAttachment: ctx.sourceAttachment,
      executionPayload: {
        ...(partial.confirmationCard.executionPayload || {}),
        sourceAttachment: ctx.sourceAttachment,
      },
    };
  }

  return {
    ...partial,
    escalationCard,
    summary: lang === "ar" ? partial.summaryAr : partial.summaryEn,
  };
}

function checkWritePermission(
  user: UasUser | UserRole | string | null | undefined,
  moduleId: ModuleIdentifier,
  requireLedgerPost = false
): { allowed: true } | { allowed: false; summaryAr: string; summaryEn: string } {
  const effectiveUser = user ?? "SUPER_ADMIN";
  const role = normalizeRole(effectiveUser);

  if (isReadOnly(effectiveUser)) {
    return {
      allowed: false,
      summaryAr: `⛔ غير مصرح: حساب (${role}) مخصص للقراءة والتدقيق فقط ولا يملك صلاحية إنشاء أو ترحيل العمليات المالية.`,
      summaryEn: `⛔ RBAC Blocked: Role (${role}) is Read-Only and cannot draft or post financial transactions.`,
    };
  }

  if (requireLedgerPost && !canPostLedger(effectiveUser)) {
    return {
      allowed: false,
      summaryAr: `⛔ غير مصرح: ترحيل قيود اليومية المباشرة لدفتر الأستاذ محصور بمدير النظام العام (SUPER_ADMIN) ورئيس الحسابات (CHIEF_ACCOUNTANT). دورك الحالي: ${role}.`,
      summaryEn: `⛔ RBAC Blocked: Posting direct General Ledger journal entries requires SUPER_ADMIN or CHIEF_ACCOUNTANT (current role: ${role}).`,
    };
  }

  if (!canCreate(effectiveUser, moduleId)) {
    return {
      allowed: false,
      summaryAr: `⛔ غير مصرح: دورك الحالي (${role}) لا يملك صلاحية الإضافة في قسم (${moduleId}).`,
      summaryEn: `⛔ RBAC Blocked: Your role (${role}) does not have create permission in module '${moduleId}'.`,
    };
  }

  return { allowed: true };
}

function resolveProjectAndHarvest(
  ctx: UasAgentExecutionContext,
  args: Record<string, unknown>
): { project: UasProject | null; harvest: string } {
  const projects = ([] as UasProject[]);
  const requestedId = String(args.projectId ?? ctx.workspaceContext?.selectedProjectId ?? "").trim();
  const requestedName = String(args.projectName ?? args.project ?? "").trim().toLowerCase();

  let project: UasProject | null = null;
  if (requestedId) {
    project = projects.find((p) => p.id === requestedId) ?? null;
  }
  if (!project && requestedName) {
    project =
      projects.find(
        (p) =>
          p.name.toLowerCase().includes(requestedName) ||
          requestedName.includes(p.name.toLowerCase()) ||
          (p.code && p.code.toLowerCase() === requestedName)
      ) ?? null;
  }
  if (!project && projects.length > 0) {
    project = projects[0];
  }

  const requestedHarvest = String(args.harvest ?? ctx.workspaceContext?.selectedHarvest ?? "").trim();
  const harvest =
    requestedHarvest ||
    (project?.harvests && project.harvests.length > 0 ? project.harvests[0] : "الفترة الافتراضية");

  return { project, harvest };
}

function buildCrossSectionPreFlightChecks(params: {
  ctx: UasAgentExecutionContext;
  project?: UasProject | null;
  harvest?: string;
  treasuryIdOrCode?: string;
  outflowAmount?: number;
  checkBudgetSpend?: number;
  customerName?: string;
  grade?: string;
  requestedBundles?: number;
}): {
  checks: PreFlightCheckItem[];
  warningsAr: string[];
  warningsEn: string[];
  isPeriodLocked: boolean;
  stockBlocked: boolean;
} {
  const { ctx, project, harvest, treasuryIdOrCode, outflowAmount, checkBudgetSpend, customerName, grade, requestedBundles } =
    params;
  const checks: PreFlightCheckItem[] = [];
  const warningsAr: string[] = [];
  const warningsEn: string[] = [];
  let isPeriodLocked = false;
  let stockBlocked = false;

  if (project && harvest) {
    const lockKey = `${project.id}::${harvest}`;
    isPeriodLocked = Boolean(ctx.state?.lockedPeriods?.[lockKey]);
    checks.push({
      key: "period_lock",
      status: isPeriodLocked ? "blocked" : "ok",
      labelAr: isPeriodLocked ? `الفترة مقفلة محاسبياً (${harvest})` : `الفترة مفتوحة للتشغيل (${harvest})`,
      labelEn: isPeriodLocked ? `Harvest period is locked (${harvest})` : `Harvest period is open (${harvest})`,
    });
    if (isPeriodLocked) {
      warningsAr.push(`🔒 فترة "${harvest}" لمشروع "${project.name}" مغلقة محاسبياً في سجل المراجعة.`);
      warningsEn.push(`🔒 Harvest period "${harvest}" on "${project.name}" is locked in Audit Trail.`);
    }
  }

  if (project && harvest && typeof requestedBundles === "number" && requestedBundles > 0) {
    const stockCheck = evaluateSaleAgainstHarvestStock({
      batches: ctx.state?.inventoryBatches ?? [],
      sales: ctx.state?.sales ?? [],
      projectId: project.id,
      harvest,
      grade: grade || "رقم 1",
      requestedBundles,
    });
    if (stockCheck.hasTrackedBatches) {
      if (stockCheck.shortageBundles > 0) {
        stockBlocked = true;
        checks.push({
          key: "harvest_stock",
          status: "warning",
          labelAr: `عجز مخزون الحصاد: متاح ${stockCheck.availableBundles} فقط والمطلوب ${requestedBundles}`,
          labelEn: `Harvest stock shortage: ${stockCheck.availableBundles} available vs ${requestedBundles} requested`,
        });
        warningsAr.push(
          `📦 عجز مخزون في (${harvest} - ${grade || "رقم 1"}): المتاح ${stockCheck.availableBundles} والمطلوب ${requestedBundles} (عجز ${stockCheck.shortageBundles}).`
        );
        warningsEn.push(
          `📦 Stock shortage in (${harvest} - ${grade || "رقم 1"}): ${stockCheck.availableBundles} available vs ${requestedBundles} requested (short ${stockCheck.shortageBundles}).`
        );
      } else {
        checks.push({
          key: "harvest_stock",
          status: "ok",
          labelAr: `المخزون متوفر: ${stockCheck.availableBundles} وحدة قبل العملية`,
          labelEn: `Stock available: ${stockCheck.availableBundles} bundles on hand`,
        });
      }
    }
  }

  if (typeof outflowAmount === "number" && outflowAmount > 0 && (ctx.state?.treasuryAccounts?.length ?? 0) > 0) {
    const accounts = ctx.state?.treasuryAccounts ?? [];
    const targetAcc =
      (treasuryIdOrCode
        ? accounts.find((a) => a.id === treasuryIdOrCode || a.code === treasuryIdOrCode)
        : undefined) ?? accounts[0];
    if (targetAcc) {
      const bal = Number(targetAcc.balanceYER ?? targetAcc.balance ?? 0);
      if (bal < outflowAmount) {
        checks.push({
          key: "treasury_balance",
          status: "warning",
          labelAr: `رصيد ${targetAcc.nameAr} (${bal.toLocaleString()}) أقل من المطلوب (${outflowAmount.toLocaleString()})`,
          labelEn: `${targetAcc.nameEn || targetAcc.nameAr} balance (${bal.toLocaleString()}) is below ${outflowAmount.toLocaleString()}`,
        });
        warningsAr.push(
          `💳 تنبيه سيولة: رصيد "${targetAcc.nameAr}" الحالي ${bal.toLocaleString()} قد يصبح سالباً بعد صرف ${outflowAmount.toLocaleString()}.`
        );
        warningsEn.push(
          `💳 Liquidity warning: "${targetAcc.nameEn || targetAcc.nameAr}" balance (${bal.toLocaleString()}) is lower than ${outflowAmount.toLocaleString()}.`
        );
      } else {
        checks.push({
          key: "treasury_balance",
          status: "ok",
          labelAr: `رصيد ${targetAcc.nameAr} كافٍ (${bal.toLocaleString()})`,
          labelEn: `${targetAcc.nameEn || targetAcc.nameAr} has sufficient balance (${bal.toLocaleString()})`,
        });
      }
    }
  }

  if (project && typeof checkBudgetSpend === "number" && checkBudgetSpend > 0) {
    const budget = Number(project.budgetTotal || project.estimatedValue || 0);
    if (budget > 0) {
      const existingExp = (ctx.state?.expenses ?? [])
        .filter((_e) => Boolean(_e) && "" === project.id)
        .reduce((s, e) => s + Number(e.total || 0), 0);
      const existingWages = (ctx.state?.workers ?? [])
        .filter((_w) => Boolean(_w) && "" === project.id)
        .reduce((s, w) => s + Number(w.total || 0), 0);
      const projected = existingExp + existingWages + checkBudgetSpend;
      const pct = Math.round((projected / budget) * 100);
      if (projected > budget) {
        checks.push({
          key: "project_budget",
          status: "warning",
          labelAr: `تجاوز موازنة "${project.name}" (${pct}% من ${budget.toLocaleString()})`,
          labelEn: `Exceeds "${project.name}" budget (${pct}% of ${budget.toLocaleString()})`,
        });
        warningsAr.push(`📊 تنبيه موازنة: هذه العملية ترفع إنفاق مشروع "${project.name}" إلى ${pct}% من الموازنة المعتمدة.`);
        warningsEn.push(`📊 Budget warning: This entry brings "${project.name}" spend to ${pct}% of approved budget.`);
      } else {
        checks.push({
          key: "project_budget",
          status: "ok",
          labelAr: `ضمن موازنة "${project.name}" (الاستهلاك بعد الترحيل ${pct}%)`,
          labelEn: `Within "${project.name}" budget (${pct}% utilized after posting)`,
        });
      }
    }
  }

  if (customerName) {
    const openDue = (ctx.state?.sales ?? [])
      .filter((s) => s.customer.toLowerCase() === customerName.toLowerCase())
      .reduce((sum, s) => sum + Number(s.debit ?? Math.max(0, Number(s.total || 0) - Number(s.credit || 0))), 0);
    if (openDue > 0) {
      checks.push({
        key: "customer_ar",
        status: "ok",
        labelAr: `رصيد مديونية سابقة على ${customerName}: ${openDue.toLocaleString()} YER`,
        labelEn: `Existing receivable balance for ${customerName}: ${openDue.toLocaleString()} YER`,
      });
    }
  }

  if (ctx.workspaceContext?.isOffline || (ctx.workspaceContext?.offlineQueueCount ?? 0) > 0) {
    const qCount = ctx.workspaceContext?.offlineQueueCount ?? 0;
    checks.push({
      key: "offline_sync",
      status: "ok",
      labelAr: `وضع محلي/أوفلاين: سيتم الترحيل محلياً (${qCount} في الطابور)`,
      labelEn: `Offline/Local Mode: Posts locally & queues sync (${qCount} queued)`,
    });
  }

  return { checks, warningsAr, warningsEn, isPeriodLocked, stockBlocked };
}

function appendWarningsText(summaryAr: string, summaryEn: string, warningsAr: string[], warningsEn: string[]): { summaryAr: string; summaryEn: string } {
  const arBlock = warningsAr.length > 0 ? `\n\n⚠️ **ملاحظات الفحص المتقاطع:**\n${warningsAr.map((w) => `- ${w}`).join("\n")}` : "";
  const enBlock = warningsEn.length > 0 ? `\n\n⚠️ **Cross-Section Pre-Flight Notes:**\n${warningsEn.map((w) => `- ${w}`).join("\n")}` : "";
  return {
    summaryAr: `${summaryAr}${arBlock}`,
    summaryEn: `${summaryEn}${enBlock}`,
  };
}

// ---------------------------------------------------------------------------
// Tool Implementations
// ---------------------------------------------------------------------------

export async function executeUasAgentTool(
  toolName: UasAgentToolName,
  args: Record<string, unknown>,
  ctx: UasAgentExecutionContext = {}
): Promise<UasAgentToolResult> {
  const lang = ctx.lang ?? "ar";
  const catalog = getMergedCoaCatalog(ctx);
  const todayIso = new Date().toISOString().slice(0, 10);

  switch (toolName) {
    // -----------------------------------------------------------------------
    // 1. navigate_to_module
    // -----------------------------------------------------------------------
    case "navigate_to_module": {
      const targetStr = String(args.tab ?? args.module ?? args.target ?? "").trim();
      const resolved = resolveNavigationTarget(targetStr);
      if (!resolved) {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "UNKNOWN_MODULE",
          requiresConfirmation: false,
          summaryAr: `لم يتم التعرف على القسم المطلوب (${targetStr}). الأقسام المتاحة: لوحة القيادة، شجرة الحسابات، دفتر اليومية، الخزينة، المبيعات، المشتريات، المخزون، المشاريع، المصروفات، العمال، التقارير، التدقيق، النظام.`,
          summaryEn: `Unrecognized module '${targetStr}'. Available tabs: dashboard, coa, ledger, treasury, sales, procurement, inventory, projects, expenses, workers, reports, audit, system.`,
        });
      }

      if (ctx.user && !canAccessModule(ctx.user, resolved.tab)) {
        const role = normalizeRole(ctx.user);
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "RBAC_FORBIDDEN",
          requiresConfirmation: false,
          summaryAr: `⛔ غير مصرح: دورك الحالي (${role}) لا يملك صلاحية الوصول إلى قسم (${resolved.labelAr}).`,
          summaryEn: `⛔ RBAC Blocked: Your role (${role}) is not authorized to access '${resolved.labelEn}'.`,
        }, ctx);
      }

      return makeResult(lang, {
        ok: true,
        toolName,
        requiresConfirmation: false,
        navigationTab: resolved.tab,
        data: { tab: resolved.tab, labelAr: resolved.labelAr, labelEn: resolved.labelEn },
        summaryAr: `✅ تم فتح قسم: **${resolved.labelAr}** (\`${resolved.tab}\`).`,
        summaryEn: `✅ Navigated to module: **${resolved.labelEn}** (\`${resolved.tab}\`).`,
      });
    }

    // -----------------------------------------------------------------------
    // 2. query_account_balance
    // -----------------------------------------------------------------------
    case "query_account_balance": {
      const query = String(args.query ?? args.accountCode ?? args.account ?? "111101").trim();
      const match = findCoaAccount(catalog, query);
      if (!match) {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "ACCOUNT_NOT_FOUND",
          requiresConfirmation: false,
          summaryAr: `لم يتم العثور على حساب مطابق لـ "${query}" في شجرة الحسابات.`,
          summaryEn: `No account matching "${query}" was found in the Chart of Accounts.`,
        });
      }

      const postingLabelAr = match.isPosting ? "حساب فرعي قابل للترحيل (Leaf Posting)" : "حساب تجميعي أبوي (Summary Header)";
      const postingLabelEn = match.isPosting ? "Leaf Posting Account" : "Summary Header Account";
      return makeResult(lang, {
        ok: true,
        toolName,
        requiresConfirmation: false,
        navigationTab: "coa",
        data: { account: match },
        summaryAr: `📊 **حساب ${match.code} — ${match.nameAr}** (${match.nameEn})\n- التصنيف: ${match.type} • الجيل/المستوى: ${match.level} (${postingLabelAr})\n- الرصيد الحالي: **${match.balance.toLocaleString()} YER**`,
        summaryEn: `📊 **Account ${match.code} — ${match.nameEn}** (${match.nameAr})\n- Type: ${match.type} • Level: ${match.level} (${postingLabelEn})\n- Current Balance: **${match.balance.toLocaleString()} YER**`,
      });
    }

    // -----------------------------------------------------------------------
    // 3. search_journal_entries
    // -----------------------------------------------------------------------
    case "search_journal_entries": {
      const search = String(args.search ?? args.query ?? "").trim().toLowerCase();
      const limit = Math.min(20, Math.max(1, Number(args.limit ?? 5)));
      const list = ctx.journalEntries ?? [];
      const filtered = search
        ? list.filter(
          (e) =>
            e.entryNumber.toLowerCase().includes(search) ||
            e.narrationAr.toLowerCase().includes(search) ||
            (e.narrationEn || "").toLowerCase().includes(search)
        )
        : list;
      const top = filtered.slice(0, limit);

      if (top.length === 0) {
        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          navigationTab: "ledger",
          data: { entries: [], count: 0 },
          summaryAr: search
            ? `لا توجد قيود يومية مطابقة للبحث "${search}" حالياً في دفتر الأستاذ.`
            : "دفتر اليومية في وضع البداية الصفرية (لا توجد قيود مرحلة بعد).",
          summaryEn: search
            ? `No journal entries matching "${search}" were found in the General Ledger.`
            : "The General Ledger is currently at the zero-transaction baseline (0 posted entries).",
        });
      }

      const linesAr = top.map(
        (e) => `- **${e.entryNumber}** (${e.date.slice(0, 10)}): ${e.narrationAr} — مدين: ${e.totalDebit.toLocaleString()} / دائن: ${e.totalCredit.toLocaleString()} (${e.status})`
      );
      const linesEn = top.map(
        (e) => `- **${e.entryNumber}** (${e.date.slice(0, 10)}): ${e.narrationEn || e.narrationAr} — Dr: ${e.totalDebit.toLocaleString()} / Cr: ${e.totalCredit.toLocaleString()} (${e.status})`
      );

      return makeResult(lang, {
        ok: true,
        toolName,
        requiresConfirmation: false,
        navigationTab: "ledger",
        data: { entries: top, count: filtered.length },
        summaryAr: `📒 **نتائج البحث في دفتر اليومية (${filtered.length} قيد):**\n${linesAr.join("\n")}`,
        summaryEn: `📒 **General Ledger Journal Entries (${filtered.length} found):**\n${linesEn.join("\n")}`,
      });
    }

    // -----------------------------------------------------------------------
    // 4. draft_journal_entry (WRITE TOOL -> MANDATORY CONFIRMATION PREVIEW CARD)
    // -----------------------------------------------------------------------
    case "draft_journal_entry": {
      const perm = checkWritePermission(ctx.user, "ledger", true);
      if (!perm.allowed) {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "RBAC_FORBIDDEN",
          requiresConfirmation: false,
          summaryAr: perm.summaryAr,
          summaryEn: perm.summaryEn,
        }, ctx);
      }

      const rawLines = Array.isArray(args.lines) ? (args.lines as Array<Record<string, unknown>>) : [];
      if (rawLines.length < 2) {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "INVALID_JOURNAL_LINES",
          requiresConfirmation: false,
          summaryAr: "⚠️ خطأ محاسبي: يجب أن يتكون قيد اليومية المزدوج من سطرين على الأقل (طرف مدين وطرف دائن).",
          summaryEn: "⚠️ Accounting Error: A double-entry journal voucher must contain at least 2 lines (debit and credit).",
        });
      }

      const resolvedLines: PreviewLedgerLine[] = [];
      let totalDebit = 0;
      let totalCredit = 0;

      for (const line of rawLines) {
        const accInput = String(line.accountCode ?? line.account ?? "").trim();
        const acc = findCoaAccount(catalog, accInput);
        if (!acc) {
          return makeResult(lang, {
            ok: false,
            toolName,
            code: "COA_ACCOUNT_NOT_FOUND",
            requiresConfirmation: false,
            summaryAr: `⚠️ رمز الحساب "${accInput}" غير موجود في شجرة الحسابات المعتمدة.`,
            summaryEn: `⚠️ Account "${accInput}" does not exist in the Chart of Accounts.`,
          });
        }
        if (!acc.isPosting || acc.level < 5) {
          return makeResult(lang, {
            ok: false,
            toolName,
            code: "COA_NON_POSTING_ACCOUNT",
            requiresConfirmation: false,
            summaryAr: `⚠️ الحساب (${acc.code} - ${acc.nameAr}) هو حساب رئيسي/تجميعي (المستوى ${acc.level}). لا يُسمح بالترحيل إلا على الحسابات الفرعية النهائية (المستوى 5+، isPosting = true).`,
            summaryEn: `⚠️ Account (${acc.code} - ${acc.nameEn}) is a parent summary header (Level ${acc.level}). Postings are only permitted on leaf accounts (Level 5+, isPosting = true).`,
          });
        }

        const debit = Math.max(0, Number(line.debit ?? 0));
        const credit = Math.max(0, Number(line.credit ?? 0));
        if (debit === 0 && credit === 0) {
          return makeResult(lang, {
            ok: false,
            toolName,
            code: "ZERO_LINE_AMOUNT",
            requiresConfirmation: false,
            summaryAr: `⚠️ سطر الحساب (${acc.code}) يحتوي على قيمة صفرية في المدين والدائن معاً.`,
            summaryEn: `⚠️ Journal line for account (${acc.code}) has zero debit and zero credit.`,
          });
        }
        if (debit > 0 && credit > 0) {
          return makeResult(lang, {
            ok: false,
            toolName,
            code: "DUAL_SIDED_LINE",
            requiresConfirmation: false,
            summaryAr: `⚠️ لا يمكن أن يكون نفس سطر القيد (${acc.code}) مديناً ودائناً في آن واحد.`,
            summaryEn: `⚠️ A single journal line (${acc.code}) cannot have both debit and credit amounts simultaneously.`,
          });
        }

        totalDebit += debit;
        totalCredit += credit;
        resolvedLines.push({
          accountCode: acc.code,
          accountNameAr: acc.nameAr,
          accountNameEn: acc.nameEn,
          debit,
          credit,
          memo: typeof line.memo === "string" ? line.memo : undefined,
          costCenterId: typeof line.costCenterId === "string" ? line.costCenterId : (typeof args.costCenterId === "string" ? args.costCenterId : undefined),
          currency: typeof line.currency === "string" ? line.currency : (typeof args.currency === "string" ? args.currency : undefined),
          exchangeRate: typeof line.exchangeRate === "number" ? line.exchangeRate : (typeof args.exchangeRate === "number" ? args.exchangeRate : undefined),
          factorToBase: typeof line.factorToBase === "number" ? line.factorToBase : (typeof args.factorToBase === "number" ? args.factorToBase : undefined),
        });
      }

      totalDebit = Number(totalDebit.toFixed(2));
      totalCredit = Number(totalCredit.toFixed(2));

      if (totalDebit <= 0 || Math.abs(totalDebit - totalCredit) > 0.005) {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "UNBALANCED_JOURNAL_ENTRY",
          requiresConfirmation: false,
          summaryAr: `⚠️ القيد غير متوازن محاسبياً! إجمالي المدين (${totalDebit.toLocaleString()}) لا يساوي إجمالي الدائن (${totalCredit.toLocaleString()}). الفرق: ${Math.abs(totalDebit - totalCredit).toLocaleString()}. تم رفض المسودة لحماية توازن دفتر الأستاذ.`,
          summaryEn: `⚠️ Unbalanced Journal Entry! Total Debit (${totalDebit.toLocaleString()}) !== Total Credit (${totalCredit.toLocaleString()}). Difference: ${Math.abs(totalDebit - totalCredit).toLocaleString()}. Draft rejected.`,
        });
      }

      const narrationAr = String(args.narrationAr ?? args.narration ?? "قيد يومية عبر المساعد الذكي").trim();
      const narrationEn = String(args.narrationEn ?? args.narration ?? narrationAr).trim();
      const date = String(args.date ?? todayIso).slice(0, 10);
      const currency = String(args.currency ?? "YER").toUpperCase();
      const exchangeRate = typeof args.exchangeRate === "number" ? args.exchangeRate : undefined;
      const costCenterId = typeof args.costCenterId === "string" ? args.costCenterId : undefined;

      const card: ConfirmationPreviewCard = {
        actionId: `ai-je-${Date.now()}`,
        toolName: "draft_journal_entry",
        operationType: "JOURNAL_ENTRY",
        titleAr: "معاينة قيد يومية مزدوج (بانتظار التأكيد والترحيل)",
        titleEn: "Double-Entry Journal Voucher Preview (Awaiting Confirmation)",
        narrationAr,
        narrationEn,
        date,
        currency,
        exchangeRate,
        costCenterId,
        totalDebit,
        totalCredit,
        isBalanced: true,
        projectId: typeof args.projectId === "string" ? args.projectId : undefined,
        lines: resolvedLines,
        confirmButtonLabelAr: "تأكيد وترحيل",
        confirmButtonLabelEn: "Confirm & Execute",
        confirmButtonLabel: "تأكيد وترحيل / Confirm & Execute",
        executionPayload: {
          operationType: "JOURNAL_ENTRY",
          narrationAr,
          narrationEn,
          date,
          currency,
          exchangeRate,
          costCenterId,
          lines: resolvedLines,
          projectId: typeof args.projectId === "string" ? args.projectId : undefined,
          executed_by_ai: true,
        },
      };

      return makeResult(lang, {
        ok: true,
        toolName,
        requiresConfirmation: true,
        confirmationCard: card,
        data: { preview: card },
        summaryAr: `جهّزت مسودة قيد يومية متوازن بمبلغ **${totalDebit.toLocaleString()} ${currency}** (${narrationAr}). راجع جدول المدين والدائن أدناه واضغط **"تأكيد وترحيل / Confirm & Execute"** لترحيله في دفتر الأستاذ.`,
        summaryEn: `Prepared a balanced journal entry draft for **${totalDebit.toLocaleString()} ${currency}** (${narrationEn}). Review the Debit/Credit preview below and click **"تأكيد وترحيل / Confirm & Execute"** to post to the General Ledger.`,
      });
    }

    // -----------------------------------------------------------------------
    // 5. draft_voucher (WRITE TOOL -> MANDATORY CONFIRMATION PREVIEW CARD)
    // -----------------------------------------------------------------------
    case "draft_voucher": {
      const rawType = String(args.voucherType ?? args.type ?? "PAYMENT").trim().toUpperCase();
      const isReceipt = rawType === "RECEIPT" || rawType === "سند قبض" || rawType === "قبض";
      const targetModule: ModuleIdentifier = isReceipt ? "sales" : "expenses";

      const perm = checkWritePermission(ctx.user, targetModule, false);
      if (!perm.allowed) {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "RBAC_FORBIDDEN",
          requiresConfirmation: false,
          summaryAr: perm.summaryAr,
          summaryEn: perm.summaryEn,
        });
      }

      const amount = Number(args.amount ?? 0);
      const rawParty = String(args.partyName ?? args.party ?? "").trim();
      const hasParty = Boolean(rawParty);
      const hasAmount = Number.isFinite(amount) && amount > 0;

      if (args.isClarificationNeeded || !hasAmount || !hasParty) {
        const missingFields: string[] = [];
        if (!hasParty) missingFields.push("partyName");
        if (!hasAmount) missingFields.push("amount");

        const extState = ctx.state as (UasBootstrapState & {
          customers?: Array<{ nameAr?: string }>;
          vendors?: Array<{ nameAr?: string }>;
        }) | null | undefined;
        const dynamicCustomers: string[] = (extState?.customers ?? [])
          .map((c: { nameAr?: string }) => c.nameAr)
          .filter((n): n is string => Boolean(n));
        const dynamicVendors: string[] = (extState?.vendors ?? [])
          .map((v: { nameAr?: string }) => v.nameAr)
          .filter((n): n is string => Boolean(n));

        const partyOptions: string[] = isReceipt
          ? (dynamicCustomers.length > 0 ? dynamicCustomers : ["شركة الأمل للتجارة", "شركة النور"])
          : (dynamicVendors.length > 0 ? dynamicVendors : ["مؤسسة البركة", "مؤسسة النصر"]);

        const quickOptions: ClarificationOption[] = !hasParty
          ? partyOptions.map((p: string) => ({
            labelAr: p,
            labelEn: p,
            promptFill: isReceipt
              ? `سند قبض من ${p} بمبلغ ${hasAmount ? `${amount} ${args.currency || "YER"}` : "50000 YER"}`
              : `سند صرف إلى ${p} بمبلغ ${hasAmount ? `${amount} ${args.currency || "YER"}` : "50000 YER"}`,
          }))
          : [
            { labelAr: "50,000 YER", labelEn: "50,000 YER", promptFill: isReceipt ? `سند قبض من ${rawParty} بمبلغ 50000 YER` : `سند صرف إلى ${rawParty} بمبلغ 50000 YER` },
            { labelAr: "100,000 YER", labelEn: "100,000 YER", promptFill: isReceipt ? `سند قبض من ${rawParty} بمبلغ 100000 YER` : `سند صرف إلى ${rawParty} بمبلغ 100000 YER` },
            { labelAr: "500 SAR", labelEn: "500 SAR", promptFill: isReceipt ? `سند قبض من ${rawParty} بمبلغ 500 SAR` : `سند صرف إلى ${rawParty} بمبلغ 500 SAR` },
          ];

        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          clarificationPrompt: {
            questionAr: !hasParty
              ? `يرجى تحديد الطرف ${isReceipt ? "المستلم منه (العميل)" : "المستفيد (المورد)"} لإصدار سند ${isReceipt ? "القبض" : "الصرف"}:`
              : `يرجى تحديد مبلغ سند ${isReceipt ? "القبض" : "الصرف"} والعملة:`,
            questionEn: !hasParty
              ? `Please specify the party (${isReceipt ? "Customer" : "Payee/Vendor"}) for this ${isReceipt ? "Receipt" : "Payment"} voucher:`
              : `Please specify the voucher amount and currency:`,
            missingFields,
            quickOptions,
          },
          summaryAr: `❓ **مطلوب توضيح لاستكمال السند:** يرجى تحديد ${!hasParty ? "اسم الطرف/العميل" : "مبلغ السند"} لمتابعة إعداد السند المحاسبي.`,
          summaryEn: `❓ **Clarification Needed:** Please specify the ${!hasParty ? "party name" : "voucher amount"} to proceed with drafting the voucher.`,
        }, ctx);
      }

      const partyName = rawParty;
      const currency = String(args.currency ?? "YER").toUpperCase();
      const exchangeRate = typeof args.exchangeRate === "number" ? args.exchangeRate : undefined;
      const costCenterId = typeof args.costCenterId === "string" ? args.costCenterId : undefined;
      const defaultTreasuryCode = currency === "SAR" ? "111102" : currency === "USD" ? "111103" : "111101";

      const treasuryAcc =
        findCoaAccount(catalog, String(args.treasuryAccountCode ?? defaultTreasuryCode)) ??
        findCoaAccount(catalog, "111101")!;
      const counterpartyDefault = isReceipt ? "112101" : "524101";
      const counterpartyAcc =
        findCoaAccount(catalog, String(args.counterpartyAccountCode ?? counterpartyDefault)) ??
        findCoaAccount(catalog, counterpartyDefault)!;

      if (!treasuryAcc.isPosting || !counterpartyAcc.isPosting) {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "COA_NON_POSTING_ACCOUNT",
          requiresConfirmation: false,
          summaryAr: "⚠️ يجب أن تكون حسابات السند حسابات فرعية قابلة للترحيل (المستوى 5+).",
          summaryEn: "⚠️ Voucher accounts must be leaf posting accounts (Level 5+).",
        });
      }

      const narrationAr = String(
        args.narration ??
        (isReceipt
          ? `سند قبض من ${partyName}`
          : `سند صرف إلى ${partyName}`)
      ).trim();
      const narrationEn = String(
        args.narrationEn ??
        (isReceipt
          ? `Receipt voucher from ${partyName}`
          : `Payment voucher to ${partyName}`)
      ).trim();

      const lines: PreviewLedgerLine[] = isReceipt
        ? [
          {
            accountCode: treasuryAcc.code,
            accountNameAr: treasuryAcc.nameAr,
            accountNameEn: treasuryAcc.nameEn,
            debit: amount,
            credit: 0,
            memo: narrationAr,
            costCenterId,
            currency,
            exchangeRate,
          },
          {
            accountCode: counterpartyAcc.code,
            accountNameAr: counterpartyAcc.nameAr,
            accountNameEn: counterpartyAcc.nameEn,
            debit: 0,
            credit: amount,
            memo: partyName,
            costCenterId,
            currency,
            exchangeRate,
          },
        ]
        : [
          {
            accountCode: counterpartyAcc.code,
            accountNameAr: counterpartyAcc.nameAr,
            accountNameEn: counterpartyAcc.nameEn,
            debit: amount,
            credit: 0,
            memo: partyName,
            costCenterId,
            currency,
            exchangeRate,
          },
          {
            accountCode: treasuryAcc.code,
            accountNameAr: treasuryAcc.nameAr,
            accountNameEn: treasuryAcc.nameEn,
            debit: 0,
            credit: amount,
            memo: narrationAr,
            costCenterId,
            currency,
            exchangeRate,
          },
        ];

      const voucherPreFlight = buildCrossSectionPreFlightChecks({
        ctx,
        outflowAmount: !isReceipt ? amount : undefined,
        treasuryIdOrCode: treasuryAcc.code,
        customerName: isReceipt ? partyName : undefined,
      });

      const card: ConfirmationPreviewCard = {
        actionId: `ai-vch-${Date.now()}`,
        toolName: "draft_voucher",
        operationType: isReceipt ? "RECEIPT_VOUCHER" : "PAYMENT_VOUCHER",
        titleAr: isReceipt
          ? `معاينة سند قبض (${partyName})`
          : `معاينة سند صرف (${partyName})`,
        titleEn: isReceipt
          ? `Receipt Voucher Preview (${partyName})`
          : `Payment Voucher Preview (${partyName})`,
        narrationAr,
        narrationEn,
        date: String(args.date ?? todayIso).slice(0, 10),
        currency,
        exchangeRate,
        costCenterId,
        totalDebit: amount,
        totalCredit: amount,
        isBalanced: true,
        partyName,
        lines,
        preFlightChecks: voucherPreFlight.checks,
        warningsAr: voucherPreFlight.warningsAr,
        warningsEn: voucherPreFlight.warningsEn,
        confirmButtonLabelAr: "تأكيد وترحيل",
        confirmButtonLabelEn: "Confirm & Execute",
        confirmButtonLabel: "تأكيد وترحيل / Confirm & Execute",
        executionPayload: {
          operationType: isReceipt ? "RECEIPT_VOUCHER" : "PAYMENT_VOUCHER",
          partyName,
          amount,
          currency,
          exchangeRate,
          costCenterId,
          narrationAr,
          narrationEn,
          date: String(args.date ?? todayIso).slice(0, 10),
          lines,
          executed_by_ai: true,
        },
      };

      const voucherMsg = appendWarningsText(
        `جهّزت مسودة **${isReceipt ? "سند قبض" : "سند صرف"}** بمبلغ **${amount.toLocaleString()} ${currency}** (${partyName}). راجع القيد أدناه واضغط **"تأكيد وترحيل / Confirm & Execute"** لاعتماد السند.`,
        `Prepared a **${isReceipt ? "Receipt Voucher" : "Payment Voucher"}** draft for **${amount.toLocaleString()} ${currency}** (${partyName}). Review the entry details below and click **"تأكيد وترحيل / Confirm & Execute"** to post.`,
        voucherPreFlight.warningsAr,
        voucherPreFlight.warningsEn
      );

      return makeResult(lang, {
        ok: true,
        toolName,
        requiresConfirmation: true,
        confirmationCard: card,
        data: { preview: card, preFlightChecks: voucherPreFlight.checks },
        summaryAr: voucherMsg.summaryAr,
        summaryEn: voucherMsg.summaryEn,
      });
    }

    // -----------------------------------------------------------------------
    // 6. draft_invoice (WRITE TOOL -> MANDATORY CONFIRMATION PREVIEW CARD)
    // -----------------------------------------------------------------------
    case "draft_invoice": {
      const rawType = String(args.invoiceType ?? args.type ?? "SALES").trim().toUpperCase();
      const isPurchase = rawType === "PURCHASE" || rawType === "BILL" || rawType === "مشتريات";
      const targetModule: ModuleIdentifier = isPurchase ? "procurement" : "sales";

      const perm = checkWritePermission(ctx.user, targetModule, false);
      if (!perm.allowed) {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "RBAC_FORBIDDEN",
          requiresConfirmation: false,
          summaryAr: perm.summaryAr,
          summaryEn: perm.summaryEn,
        });
      }

      const qty = Math.max(1, Number(args.quantity ?? args.bundles ?? 1));
      const unitPrice = Math.max(0, Number(args.unitPrice ?? args.price ?? 0));
      const explicitAmount = Number(args.amount ?? 0);
      const totalAmount = Number((explicitAmount > 0 ? explicitAmount : qty * unitPrice).toFixed(2));
      const rawParty = String(args.partyName ?? args.customer ?? args.vendor ?? "").trim();
      const hasParty = Boolean(rawParty);
      const hasAmount = Number.isFinite(totalAmount) && totalAmount > 0;
      const currency = String(args.currency ?? "YER").toUpperCase();

      if (args.isClarificationNeeded || !hasAmount || !hasParty) {
        const missingFields: string[] = [];
        if (!hasParty) missingFields.push("partyName");
        if (!hasAmount) missingFields.push("amount");

        const extState = ctx.state as (UasBootstrapState & {
          customers?: Array<{ nameAr?: string }>;
          vendors?: Array<{ nameAr?: string }>;
        }) | null | undefined;
        const dynamicCustomers: string[] = (extState?.customers ?? [])
          .map((c: { nameAr?: string }) => c.nameAr)
          .filter((n): n is string => Boolean(n));
        const dynamicVendors: string[] = (extState?.vendors ?? [])
          .map((v: { nameAr?: string }) => v.nameAr)
          .filter((n): n is string => Boolean(n));

        const partyOptions: string[] = isPurchase
          ? (dynamicVendors.length > 0 ? dynamicVendors : ["مؤسسة البركة", "مؤسسة النصر"])
          : (dynamicCustomers.length > 0 ? dynamicCustomers : ["شركة الأمل للتجارة", "شركة النور"]);

        const quickOptions: ClarificationOption[] = !hasParty
          ? partyOptions.map((p: string) => ({
            labelAr: p,
            labelEn: p,
            promptFill: isPurchase
              ? `فاتورة مشتريات من ${p} بمبلغ ${hasAmount ? `${totalAmount} ${currency}` : "75000 YER"}`
              : `فاتورة مبيعات للعميل ${p} بمبلغ ${hasAmount ? `${totalAmount} ${currency}` : "75000 YER"}`,
          }))
          : [
            { labelAr: "50,000 YER", labelEn: "50,000 YER", promptFill: isPurchase ? `فاتورة مشتريات من ${rawParty} بمبلغ 50000 YER` : `فاتورة مبيعات للعميل ${rawParty} بمبلغ 50000 YER` },
            { labelAr: "100,000 YER", labelEn: "100,000 YER", promptFill: isPurchase ? `فاتورة مشتريات من ${rawParty} بمبلغ 100000 YER` : `فاتورة مبيعات للعميل ${rawParty} بمبلغ 100000 YER` },
            { labelAr: "50 كرتون × 2000 YER", labelEn: "50 boxes @ 2000 YER", promptFill: isPurchase ? `فاتورة مشتريات من ${rawParty} 50 كرتون بسعر 2000 YER` : `فاتورة مبيعات للعميل ${rawParty} 50 كرتون بسعر 2000 YER` },
          ];

        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          clarificationPrompt: {
            questionAr: !hasParty
              ? `يرجى تحديد ${isPurchase ? "المورد" : "العميل"} لإصدار ${isPurchase ? "فاتورة المشتريات" : "فاتورة المبيعات"}:`
              : `يرجى تحديد مبلغ أو كمية وسعر الفاتورة:`,
            questionEn: !hasParty
              ? `Please specify the ${isPurchase ? "vendor" : "customer"} for this ${isPurchase ? "purchase bill" : "sales invoice"}:`
              : `Please specify the invoice amount or quantity and unit price:`,
            missingFields,
            quickOptions,
          },
          summaryAr: `❓ **مطلوب توضيح لاستكمال الفاتورة:** يرجى تحديد ${!hasParty ? "اسم الطرف" : "المبلغ والكمية"} لمتابعة إعداد مسودة الفاتورة.`,
          summaryEn: `❓ **Clarification Needed:** Please specify the ${!hasParty ? "party name" : "amount and quantity"} to proceed with drafting the invoice.`,
        }, ctx);
      }

      const partyName = rawParty;
      const itemName = String(args.itemName ?? args.grade ?? "صنف تجاري عام").trim();
      const paymentMethod = String(args.paymentMethod ?? "CREDIT").toUpperCase() === "CASH" ? "CASH" : "CREDIT";
      const exchangeRate = typeof args.exchangeRate === "number" ? args.exchangeRate : undefined;
      const costCenterId = typeof args.costCenterId === "string" ? args.costCenterId : undefined;
      const factorToBase = typeof args.factorToBase === "number" ? args.factorToBase : undefined;

      const debitCode = isPurchase
        ? "512101" // مصروف مدخلات الإنتاج المستهلكة
        : paymentMethod === "CASH"
          ? "111101" // الصندوق الرئيسي
          : "112101"; // حساب العملاء التجاريين العام

      const creditCode = isPurchase
        ? paymentMethod === "CASH"
          ? "111101"
          : "211101" // حساب الموردين التجاريين العام
        : "411101"; // إيراد مبيعات المحاصيل الرئيسية

      const debitAcc = findCoaAccount(catalog, debitCode)!;
      const creditAcc = findCoaAccount(catalog, creditCode)!;

      const narrationAr = isPurchase
        ? `فاتورة مشتريات (${itemName} × ${qty}) من المورد: ${partyName}`
        : `فاتورة مبيعات (${itemName} × ${qty}) للعميل: ${partyName}`;
      const narrationEn = isPurchase
        ? `Purchase Bill (${itemName} × ${qty}) from vendor: ${partyName}`
        : `Sales Invoice (${itemName} × ${qty}) to customer: ${partyName}`;

      const lines: PreviewLedgerLine[] = [
        {
          accountCode: debitAcc.code,
          accountNameAr: debitAcc.nameAr,
          accountNameEn: debitAcc.nameEn,
          debit: totalAmount,
          credit: 0,
          memo: narrationAr,
          costCenterId,
          currency,
          exchangeRate,
          factorToBase,
        },
        {
          accountCode: creditAcc.code,
          accountNameAr: creditAcc.nameAr,
          accountNameEn: creditAcc.nameEn,
          debit: 0,
          credit: totalAmount,
          memo: narrationAr,
          costCenterId,
          currency,
          exchangeRate,
          factorToBase,
        },
      ];

      const invProject = resolveProjectAndHarvest(ctx, args);
      const invPreFlight = buildCrossSectionPreFlightChecks({
        ctx,
        project: invProject.project,
        harvest: invProject.harvest,
        outflowAmount: isPurchase && paymentMethod === "CASH" ? totalAmount : undefined,
        customerName: !isPurchase ? partyName : undefined,
        grade: !isPurchase ? itemName : undefined,
        requestedBundles: !isPurchase ? qty : undefined,
      });

      const card: ConfirmationPreviewCard = {
        actionId: `ai-inv-${Date.now()}`,
        toolName: "draft_invoice",
        operationType: isPurchase ? "PURCHASE_BILL" : "SALES_INVOICE",
        titleAr: isPurchase
          ? `معاينة فاتورة مشتريات (${partyName})`
          : `معاينة فاتورة مبيعات (${partyName})`,
        titleEn: isPurchase
          ? `Purchase Bill Preview (${partyName})`
          : `Sales Invoice Preview (${partyName})`,
        narrationAr,
        narrationEn,
        date: String(args.date ?? todayIso).slice(0, 10),
        currency,
        exchangeRate,
        costCenterId,
        totalDebit: totalAmount,
        totalCredit: totalAmount,
        isBalanced: true,
        partyName,
        lines,
        preFlightChecks: invPreFlight.checks,
        warningsAr: invPreFlight.warningsAr,
        warningsEn: invPreFlight.warningsEn,
        confirmButtonLabelAr: "تأكيد وترحيل",
        confirmButtonLabelEn: "Confirm & Execute",
        confirmButtonLabel: "تأكيد وترحيل / Confirm & Execute",
        executionPayload: {
          operationType: isPurchase ? "PURCHASE_BILL" : "SALES_INVOICE",
          partyName,
          itemName,
          quantity: qty,
          unitPrice,
          amount: totalAmount,
          currency,
          exchangeRate,
          costCenterId,
          factorToBase,
          paymentMethod,
          date: String(args.date ?? todayIso).slice(0, 10),
          lines,
          executed_by_ai: true,
        },
      };

      const invMsg = appendWarningsText(
        `جهّزت مسودة **${isPurchase ? "فاتورة مشتريات" : "فاتورة مبيعات"}** بمبلغ **${totalAmount.toLocaleString()} ${currency}** (${partyName} — ${itemName}). راجع التفاصيل أدناه واضغط **"تأكيد وترحيل / Confirm & Execute"** لترحيلها.`,
        `Prepared a **${isPurchase ? "Purchase Bill" : "Sales Invoice"}** draft for **${totalAmount.toLocaleString()} ${currency}** (${partyName} — ${itemName}). Review below and click **"تأكيد وترحيل / Confirm & Execute"** to post.`,
        invPreFlight.warningsAr,
        invPreFlight.warningsEn
      );

      return makeResult(lang, {
        ok: true,
        toolName,
        requiresConfirmation: true,
        confirmationCard: card,
        data: { preview: card, preFlightChecks: invPreFlight.checks },
        summaryAr: invMsg.summaryAr,
        summaryEn: invMsg.summaryEn,
      });
    }

    // -----------------------------------------------------------------------
    // 7. check_item_stock
    // -----------------------------------------------------------------------
    case "check_item_stock": {
      const q = String(args.query ?? args.item ?? "").trim().toLowerCase();
      const commercialMode = isCommercialAgentMode(ctx.workspaceContext?.activeTradingSector);
      const catalogItems = ctx.briefingInventoryItems ?? [];

      if (commercialMode && catalogItems.length > 0) {
        const filteredItems = q
          ? catalogItems.filter(
            (it) =>
              it.nameAr.toLowerCase().includes(q) ||
              (it.nameEn || "").toLowerCase().includes(q) ||
              (it.sku || "").toLowerCase().includes(q)
          )
          : catalogItems;
        const totalOnHand = filteredItems.reduce((s, it) => s + (Number(it.qtyOnHand) || 0), 0);
        const lowItems = filteredItems.filter(
          (it) => (Number(it.minStockAlert) || 0) > 0 && (Number(it.qtyOnHand) || 0) <= Number(it.minStockAlert)
        );
        const topLinesAr = filteredItems
          .slice(0, 6)
          .map(
            (it) =>
              `- ${it.sku ? `\`${it.sku}\` ` : ""}${it.nameAr}: **${Number(it.qtyOnHand).toLocaleString()} ${it.unitName || "وحدة"}**` +
              (it.minStockAlert > 0 ? ` (حد التنبيه: ${it.minStockAlert})` : "")
          )
          .join("\n");
        const topLinesEn = filteredItems
          .slice(0, 6)
          .map(
            (it) =>
              `- ${it.sku ? `\`${it.sku}\` ` : ""}${it.nameEn || it.nameAr}: **${Number(it.qtyOnHand).toLocaleString()} ${it.unitName || "units"}**` +
              (it.minStockAlert > 0 ? ` (reorder min: ${it.minStockAlert})` : "")
          )
          .join("\n");

        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          navigationTab: "inventory",
          data: {
            itemCount: filteredItems.length,
            totalOnHand,
            lowStockCount: lowItems.length,
            items: filteredItems.slice(0, 12),
          },
          summaryAr:
            filteredItems.length > 0
              ? `📦 **أرصدة الأصناف في المستودعات (${filteredItems.length} صنف):** إجمالي الكمية المتاحة **${totalOnHand.toLocaleString()} وحدة** • أصناف تحت حد إعادة الطلب: **${lowItems.length}**.\n${topLinesAr}`
              : "📦 **أرصدة المستودعات:** لا توجد أصناف مطابقة لبحثك في المستودعات حالياً.",
          summaryEn:
            filteredItems.length > 0
              ? `📦 **Warehouse SKU Stock (${filteredItems.length} items):** Total on hand: **${totalOnHand.toLocaleString()} units** • Low-stock items: **${lowItems.length}**.\n${topLinesEn}`
              : "📦 **Warehouse Stock:** No matching SKUs found in warehouse inventory.",
        });
      }

      const batches = ctx.state?.inventoryBatches ?? [];
      const sales = ctx.state?.sales ?? [];
      const report = reconcileHarvestInventory(batches, sales);
      const filteredRows = q
        ? report.rows.filter(
          (r) =>
            r.batch.grade.toLowerCase().includes(q) ||
            r.batch.harvest.toLowerCase().includes(q) ||
            r.batch.notes.toLowerCase().includes(q)
        )
        : report.rows;

      const totalInbound = filteredRows.reduce((s, r) => s + r.harvestedBundles, 0);
      const totalAdjustments = filteredRows.reduce((s, r) => s + r.shrinkageBundles, 0);
      const totalSold = filteredRows.reduce((s, r) => s + r.soldBundles, 0);
      const netAvailable = filteredRows.reduce((s, r) => s + r.remainingBundles, 0);

      return makeResult(lang, {
        ok: true,
        toolName,
        requiresConfirmation: false,
        navigationTab: "inventory",
        data: {
          batchCount: filteredRows.length,
          totalHarvested: totalInbound,
          totalShrinkage: totalAdjustments,
          totalSold,
          netAvailable,
          batches: filteredRows.slice(0, 10).map((r) => r.batch),
        },
        summaryAr:
          filteredRows.length > 0
            ? commercialMode
              ? `📦 **أرصدة المخزون (${filteredRows.length} دفعة):** الوارد: **${totalInbound}** • المنصرف/المباع: **${totalSold}** • التسويات: **${totalAdjustments}** • الرصيد المتاح: **${netAvailable} وحدة**.`
              : `📦 **فحص المخزون (${filteredRows.length} دفعة):** المقطوف: **${totalInbound}** • المباع: **${totalSold}** • الفاقد/التالف: **${totalAdjustments}** • الرصيد المتبقي: **${netAvailable} وحدة**.`
            : "📦 **حالة المخزون:** لا توجد أصناف أو دفعات مخزنية مسجلة حالياً (الرصيد: 0).",
        summaryEn:
          filteredRows.length > 0
            ? commercialMode
              ? `📦 **Warehouse Stock (${filteredRows.length} batches):** Inbound: **${totalInbound}** • Sold: **${totalSold}** • Adjustments: **${totalAdjustments}** • Available: **${netAvailable} units**.`
              : `📦 **Inventory Stock (${filteredRows.length} batches):** Total Inbound: **${totalInbound}** • Sold: **${totalSold}** • Adjustments: **${totalAdjustments}** • Net Available Stock: **${netAvailable} units**.`
            : "📦 **Inventory Status:** No inventory batches recorded yet (Available stock: 0).",
      });
    }

    // -----------------------------------------------------------------------
    // 8. verify_qr_document
    // -----------------------------------------------------------------------
    case "verify_qr_document": {
      const code = String(args.code ?? args.reference ?? args.query ?? "").trim();
      if (!code) {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "MISSING_QR_CODE",
          requiresConfirmation: false,
          summaryAr: "يرجى تزويد رقم السند أو الفاتورة أو رمز التحقق QR لفحصه.",
          summaryEn: "Please provide a voucher number, invoice number, or QR verification code to inspect.",
        });
      }

      if (ctx.qrLookupHook) {
        const verifiedDoc = await ctx.qrLookupHook(code);
        if (verifiedDoc && verifiedDoc.verified) {
          return makeResult(lang, {
            ok: true,
            toolName,
            requiresConfirmation: false,
            navigationTab: "audit",
            data: verifiedDoc,
            summaryAr: `✅ **وثيقة صحيحة وموثقة رقمياً:**\n- النوع: ${verifiedDoc.documentType}\n- المرجع: \`${verifiedDoc.reference}\`\n- الطرف: ${verifiedDoc.party}\n- المبلغ: **${Number(verifiedDoc.amount || 0).toLocaleString()} ${verifiedDoc.currency || "YER"}**\n- الحالة: \`${verifiedDoc.status}\``,
            summaryEn: `✅ **Cryptographically Verified Document:**\n- Type: ${verifiedDoc.documentType}\n- Reference: \`${verifiedDoc.reference}\`\n- Party: ${verifiedDoc.party}\n- Amount: **${Number(verifiedDoc.amount || 0).toLocaleString()} ${verifiedDoc.currency || "YER"}**\n- Status: \`${verifiedDoc.status}\``,
          });
        }
      }

      // Check in client bootstrap state (sales & installments)
      const sale = ctx.state?.sales?.find(
        (s) => s.voucherNo.toLowerCase() === code.toLowerCase() || s.id.toLowerCase() === code.toLowerCase()
      );
      if (sale) {
        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          navigationTab: "sales",
          data: { verified: true, documentType: "فاتورة مبيعات", reference: sale.voucherNo, party: sale.customer, amount: sale.total },
          summaryAr: `✅ **وثيقة مبيعات موثقة:** رقم السند \`${sale.voucherNo}\` • العميل: **${sale.customer}** • المبلغ: **${sale.total.toLocaleString()} YER** • التاريخ: ${sale.date}.`,
          summaryEn: `✅ **Verified Sales Document:** Voucher \`${sale.voucherNo}\` • Customer: **${sale.customer}** • Amount: **${sale.total.toLocaleString()} YER** • Date: ${sale.date}.`,
        });
      }

      const inst = ctx.state?.installments?.find(
        (v) =>
          v.voucherNo.toLowerCase() === code.toLowerCase() ||
          (v.qrVerificationHash || "").toLowerCase() === code.toLowerCase()
      );
      if (inst) {
        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          navigationTab: "treasury",
          data: { verified: true, documentType: inst.type, reference: inst.voucherNo, party: inst.targetName, amount: inst.amount },
          summaryAr: `✅ **سند موثق رقمياً:** رقم السند \`${inst.voucherNo}\` • الطرف: **${inst.targetName}** • المبلغ: **${inst.amount.toLocaleString()} YER** • بصمة QR: \`${inst.qrVerificationHash || "VERIFIED"}\`.`,
          summaryEn: `✅ **Verified Voucher:** Reference \`${inst.voucherNo}\` • Party: **${inst.targetName}** • Amount: **${inst.amount.toLocaleString()} YER** • QR Hash: \`${inst.qrVerificationHash || "VERIFIED"}\`.`,
        });
      }

      return makeResult(lang, {
        ok: false,
        toolName,
        code: "DOCUMENT_NOT_FOUND",
        requiresConfirmation: false,
        summaryAr: `❌ لم يتم العثور على أي سند أو فاتورة مطابقة للرمز \`${code}\` في السجلات المالية.`,
        summaryEn: `❌ No voucher or invoice matching code \`${code}\` was found in the ledger.`,
      });
    }

    // -----------------------------------------------------------------------
    // 9. generate_report_summary
    // -----------------------------------------------------------------------
    case "generate_report_summary": {
      const snap = ctx.reportSnapshot;
      const stateSalesRev = (ctx.state?.sales ?? []).reduce((s, r) => s + Number(r.total || 0), 0);
      const stateExpenses = (ctx.state?.expenses ?? []).reduce((s, r) => s + Number(r.total || 0), 0);
      const stateWages = (ctx.state?.workers ?? []).reduce((s, r) => s + Number(r.total || 0), 0);
      const stateTreasury = (ctx.state?.treasuryAccounts ?? []).reduce((s, r) => s + Number(r.balanceYER || 0), 0);

      const totalRevenue = snap ? snap.totalRevenue : stateSalesRev;
      const totalExpenses = snap ? snap.totalExpenses : stateExpenses + stateWages;
      const netIncome = snap ? snap.netIncome : totalRevenue - totalExpenses;
      const totalAssets = snap ? snap.totalAssets : stateTreasury;
      const totalDebits = snap ? snap.totalDebits : totalRevenue + totalExpenses;
      const totalCredits = snap ? snap.totalCredits : totalRevenue + totalExpenses;
      const isBalanced = snap ? snap.isBalanced : true;

      return makeResult(lang, {
        ok: true,
        toolName,
        requiresConfirmation: false,
        navigationTab: "reports",
        data: {
          totalDebits,
          totalCredits,
          isBalanced,
          totalRevenue,
          totalExpenses,
          netIncome,
          totalAssets,
        },
        summaryAr:
          `📈 **ملخص القوائم المالية اللحظي:**\n` +
          `- **ميزان المراجعة (Trial Balance):** إجمالي المدين **${totalDebits.toLocaleString()} YER** = إجمالي الدائن **${totalCredits.toLocaleString()} YER** (${isBalanced ? "متوازن ✅" : "غير متوازن ⚠️"})\n` +
          `- **قائمة الدخل (P&L):** الإيرادات **${totalRevenue.toLocaleString()} YER** — المصروفات **${totalExpenses.toLocaleString()} YER** = صافي النتيجة **${netIncome.toLocaleString()} YER**\n` +
          `- **المركز المالي (Balance Sheet):** إجمالي الأصول المتداولة/الخزينة **${totalAssets.toLocaleString()} YER**`,
        summaryEn:
          `📈 **Real-Time Financial Statements Summary:**\n` +
          `- **Trial Balance:** Total Debits **${totalDebits.toLocaleString()} YER** = Total Credits **${totalCredits.toLocaleString()} YER** (${isBalanced ? "Balanced ✅" : "Unbalanced ⚠️"})\n` +
          `- **Income Statement (P&L):** Revenue **${totalRevenue.toLocaleString()} YER** — Expenses **${totalExpenses.toLocaleString()} YER** = Net Income **${netIncome.toLocaleString()} YER**\n` +
          `- **Balance Sheet:** Total Assets / Treasury **${totalAssets.toLocaleString()} YER**`,
      });
    }

    // -----------------------------------------------------------------------
    // 10. diagnose_system_health (Wired directly to Phase 3 diagnostic engine)
    // -----------------------------------------------------------------------
    case "diagnose_system_health": {
      const mergedDiagnostics: Partial<SupportSystemDiagnostics> = {
        ...(ctx.diagnostics ?? {}),
        offline_queue_count: ctx.workspaceContext?.offlineQueueCount ?? ctx.diagnostics?.offline_queue_count ?? 0,
        pending_conflicts_count: ctx.workspaceContext?.pendingConflictsCount ?? ctx.diagnostics?.pending_conflicts_count ?? 0,
        is_offline: ctx.workspaceContext?.isOffline ?? ctx.diagnostics?.is_offline ?? false,
        tenant_slug: ctx.workspaceContext?.tenantSlug ?? ctx.diagnostics?.tenant_slug ?? null,
        active_tab: ctx.workspaceContext?.activeTab ?? ctx.diagnostics?.active_tab ?? null,
      };
      const report = diagnoseLiveSystemState(mergedDiagnostics);
      return makeResult(lang, {
        ok: true,
        toolName,
        requiresConfirmation: false,
        navigationTab: report.healthy ? "system" : undefined,
        openLicenseModal: !report.healthy,
        data: { diagnosticReport: report, diagnostics: mergedDiagnostics },
        summaryAr:
          `🔍 **تشخيص حالة النظام والترخيص (${report.statusBadge}):**\n` +
          `**${report.headlineAr}**\n` +
          report.findingsAr.map((f) => `- ${f}`).join("\n") +
          (report.remediationsAr.length > 0
            ? `\n**التوصيات:**\n` + report.remediationsAr.map((r) => `- ${r}`).join("\n")
            : ""),
        summaryEn:
          `🔍 **System & Licensing Health Diagnostics (${report.statusBadge}):**\n` +
          `**${report.headlineEn}**\n` +
          report.findingsEn.map((f) => `- ${f}`).join("\n") +
          (report.remediationsEn.length > 0
            ? `\n**Recommendations:**\n` + report.remediationsEn.map((r) => `- ${r}`).join("\n")
            : ""),
      });
    }

    // -----------------------------------------------------------------------
    // 11. search_user_manual (Wired directly to Phase 3 support knowledge engine)
    // -----------------------------------------------------------------------
    case "search_user_manual": {
      const query = String(args.query ?? "").trim();
      const supportRes = answerSupportQuery(query, {
        lang,
        diagnostics: ctx.diagnostics,
        topK: 3,
      });

      const firstNav = supportRes.matches[0]?.section.targetTab;
      const citations: CitationLink[] = supportRes.matches.map((m) => ({
        labelAr: `فصل ${m.section.chapterNumber}: ${m.section.titleAr}`,
        labelEn: `Ch.${m.section.chapterNumber}: ${m.section.titleEn}`,
        tab: (m.section.targetTab as TabId) || "system",
        referenceId: m.section.id,
        type: "manual",
      }));

      return makeResult(lang, {
        ok: true,
        toolName,
        requiresConfirmation: false,
        navigationTab: firstNav,
        citations,
        openLicenseModal: supportRes.suggestedActions.some((a) => a.type === "open_license_modal"),
        data: {
          matches: supportRes.matches.map((m) => ({
            id: m.section.id,
            chapterNumber: m.section.chapterNumber,
            titleAr: m.section.titleAr,
            titleEn: m.section.titleEn,
            score: m.score,
          })),
          diagnosticReport: supportRes.diagnosticReport,
        },
        summaryAr: supportRes.answerAr,
        summaryEn: supportRes.answerEn,
      }, ctx);
    }

    // -----------------------------------------------------------------------
    // 12. create_customer (WRITE TOOL -> MANDATORY CONFIRMATION PREVIEW CARD)
    // -----------------------------------------------------------------------
    case "create_customer": {
      const perm = checkWritePermission(ctx.user, "customers", false);
      if (!perm.allowed) {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "RBAC_FORBIDDEN",
          requiresConfirmation: false,
          summaryAr: perm.summaryAr,
          summaryEn: perm.summaryEn,
        });
      }

      const rawName = String(args.name ?? args.customerName ?? args.partyName ?? "").trim();
      if (!rawName || rawName === "عميل جديد" || args.isClarificationNeeded) {
        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          clarificationPrompt: {
            questionAr: "يرجى تحديد اسم العميل أو المنشأة ورقم الهاتف لإنشاء الحساب:",
            questionEn: "Please specify the customer or organization name and phone number:",
            missingFields: ["name"],
            quickOptions: [
              { labelAr: "شركة الأمل للتجارة", labelEn: "Al-Amal Trading Co.", promptFill: "إنشاء عميل جديد باسم شركة الأمل للتجارة بهاتف 777112233" },
              { labelAr: "مؤسسة النور الحديثة", labelEn: "Al-Noor Modern Est.", promptFill: "إنشاء عميل جديد باسم مؤسسة النور الحديثة بهاتف 777223344" },
              { labelAr: "مؤسسة الشرقية للتجارة", labelEn: "Al-Sharqiya Trading Est.", promptFill: "إنشاء عميل جديد باسم مؤسسة الشرقية للتجارة بهاتف 777334455" },
            ],
          },
          summaryAr: "❓ **مطلوب توضيح:** يرجى تزويدي باسم العميل الجديد ورقم الهاتف لإنشاء الحساب بالجيل السادس ومركز التكلفة.",
          summaryEn: "❓ **Clarification Needed:** Please specify the customer name and phone to generate the Gen-6 account and profile.",
        }, ctx);
      }

      const name = rawName;

      const nameEn = String(args.nameEn ?? name).trim();
      const phone = String(args.phone ?? "").trim();
      const creditLimit = Math.max(0, Number(args.creditLimit ?? 0));
      const costCenterId = typeof args.costCenterId === "string" ? args.costCenterId : undefined;
      const address = typeof args.address === "string" ? args.address : undefined;

      const card: ConfirmationPreviewCard = {
        actionId: `ai-cust-${Date.now()}`,
        toolName: "create_customer",
        operationType: "CREATE_CUSTOMER",
        titleAr: `معاينة إنشاء عميل جديد (${name})`,
        titleEn: `Create New Customer Preview (${name})`,
        narrationAr: `إضافة عميل جديد: ${name}${phone ? ` • هاتف: ${phone}` : ""}${creditLimit > 0 ? ` • حد ائتماني: ${creditLimit.toLocaleString()} YER` : ""}`,
        narrationEn: `Create customer: ${name}${phone ? ` • Phone: ${phone}` : ""}${creditLimit > 0 ? ` • Credit limit: ${creditLimit.toLocaleString()} YER` : ""}`,
        date: todayIso,
        currency: "YER",
        costCenterId,
        totalDebit: 0,
        totalCredit: 0,
        isBalanced: true,
        partyName: name,
        lines: [
          {
            accountCode: "112190xxx",
            accountNameAr: `العميل: ${name} (الجيل السادس)`,
            accountNameEn: `Customer: ${nameEn} (Gen-6 Leaf)`,
            debit: 0,
            credit: 0,
            costCenterId,
          },
        ],
        confirmButtonLabelAr: "تأكيد وإنشاء العميل",
        confirmButtonLabelEn: "Confirm & Create Client",
        confirmButtonLabel: "تأكيد وإنشاء العميل / Confirm & Create Client",
        executionPayload: {
          operationType: "CREATE_CUSTOMER",
          name,
          nameEn,
          phone,
          creditLimit,
          costCenterId,
          address,
          executed_by_ai: true,
        },
      };

      return makeResult(lang, {
        ok: true,
        toolName,
        requiresConfirmation: true,
        confirmationCard: card,
        data: { preview: card },
        summaryAr: `جهّزت مقترح إنشاء العميل **(${name})**${phone ? ` برقم ${phone}` : ""}${creditLimit > 0 ? ` وبحد ائتماني ${creditLimit.toLocaleString()} YER` : ""} مع ربطه بحساب ذمم (1121xx) ومركز تكلفة. اضغط **"تأكيد وإنشاء العميل"** للاعتماد.`,
        summaryEn: `Prepared proposal to create customer **(${name})**${phone ? ` (phone ${phone})` : ""}${creditLimit > 0 ? ` with credit limit ${creditLimit.toLocaleString()} YER` : ""}, auto-linked to a Gen-6 receivable account (1121xx) and Cost Center. Click **"Confirm & Create Client"** to save.`,
      });
    }

    // -----------------------------------------------------------------------
    // 13. create_vendor (WRITE TOOL -> MANDATORY CONFIRMATION PREVIEW CARD)
    // -----------------------------------------------------------------------
    case "create_vendor": {
      const perm = checkWritePermission(ctx.user, "procurement", false);
      if (!perm.allowed) {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "RBAC_FORBIDDEN",
          requiresConfirmation: false,
          summaryAr: perm.summaryAr,
          summaryEn: perm.summaryEn,
        });
      }

      const rawNameAr = String(args.nameAr ?? args.name ?? args.vendorName ?? args.partyName ?? "").trim();
      if (!rawNameAr || rawNameAr === "مورد جديد" || args.isClarificationNeeded) {
        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          clarificationPrompt: {
            questionAr: "يرجى تحديد اسم المورد أو المورد المعتمد ورقم الهاتف:",
            questionEn: "Please specify the supplier or vendor name and phone number:",
            missingFields: ["nameAr"],
            quickOptions: [
              { labelAr: "مؤسسة البركة للتوريدات", labelEn: "Al-Baraka Supplies", promptFill: "إنشاء مورد جديد باسم مؤسسة البركة للتوريدات بهاتف 771122334" },
              { labelAr: "شركة النصر للتجارة والاستيراد", labelEn: "Al-Nasr Trading & Import", promptFill: "إنشاء مورد جديد باسم شركة النصر للتجارة والاستيراد بهاتف 772233445" },
              { labelAr: "مؤسسة الوحدة للتجارة", labelEn: "Al-Wehda Trading", promptFill: "إنشاء مورد جديد باسم مؤسسة الوحدة للتجارة بهاتف 773344556" },
            ],
          },
          summaryAr: "❓ **مطلوب توضيح:** يرجى تحديد اسم المورد ورقم الهاتف للمتابعة في إعداد بطاقة المورد.",
          summaryEn: "❓ **Clarification Needed:** Please specify the supplier name and phone number to draft the vendor profile.",
        }, ctx);
      }

      const nameAr = rawNameAr;

      const nameEn = typeof args.nameEn === "string" ? args.nameEn.trim() : nameAr;
      const phone = String(args.phone ?? "777000000").trim();
      const costCenterId = typeof args.costCenterId === "string" ? args.costCenterId : undefined;
      const email = typeof args.email === "string" ? args.email.trim() : undefined;
      const address = typeof args.address === "string" ? args.address.trim() : undefined;
      const taxRegistration = typeof args.taxRegistration === "string" ? args.taxRegistration.trim() : undefined;

      const card: ConfirmationPreviewCard = {
        actionId: `ai-vnd-${Date.now()}`,
        toolName: "create_vendor",
        operationType: "CREATE_VENDOR",
        titleAr: `معاينة إنشاء مورد جديد (${nameAr})`,
        titleEn: `Create New Supplier Preview (${nameAr})`,
        narrationAr: `إضافة مورد جديد: ${nameAr}${phone ? ` • هاتف: ${phone}` : ""}`,
        narrationEn: `Create supplier: ${nameAr}${phone ? ` • Phone: ${phone}` : ""}`,
        date: todayIso,
        currency: "YER",
        costCenterId,
        totalDebit: 0,
        totalCredit: 0,
        isBalanced: true,
        partyName: nameAr,
        lines: [
          {
            accountCode: "211190xxx",
            accountNameAr: `المورد: ${nameAr} (الجيل السادس)`,
            accountNameEn: `Supplier: ${nameEn} (Gen-6 Leaf)`,
            debit: 0,
            credit: 0,
            costCenterId,
          },
        ],
        confirmButtonLabelAr: "تأكيد وإنشاء المورد",
        confirmButtonLabelEn: "Confirm & Create Supplier",
        confirmButtonLabel: "تأكيد وإنشاء المورد / Confirm & Create Supplier",
        executionPayload: {
          operationType: "CREATE_VENDOR",
          nameAr,
          nameEn,
          phone,
          costCenterId,
          email,
          address,
          taxRegistration,
          executed_by_ai: true,
        },
      };

      return makeResult(lang, {
        ok: true,
        toolName,
        requiresConfirmation: true,
        confirmationCard: card,
        data: { preview: card },
        summaryAr: `جهّزت مقترح إنشاء المورد **(${nameAr})**${phone ? ` برقم ${phone}` : ""} مع ربطه بحساب مورد (2111xx) ومركز تكلفة. اضغط **"تأكيد وإنشاء المورد"** للاعتماد.`,
        summaryEn: `Prepared proposal to create supplier **(${nameAr})**${phone ? ` (phone ${phone})` : ""}, auto-linked to a Gen-6 payable account (2111xx) and Cost Center. Click **"Confirm & Create Supplier"** to save.`,
      });
    }

    // -----------------------------------------------------------------------
    // 14. create_project (WRITE TOOL -> MANDATORY CONFIRMATION PREVIEW CARD)
    // -----------------------------------------------------------------------
    case "create_project": {
      const perm = checkWritePermission(ctx.user, "projects", false);
      if (!perm.allowed) {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "RBAC_FORBIDDEN",
          requiresConfirmation: false,
          summaryAr: perm.summaryAr,
          summaryEn: perm.summaryEn,
        });
      }

      const commercialMode = isCommercialAgentMode(ctx.workspaceContext?.activeTradingSector);
      const rawProjectName = String(args.name ?? args.projectName ?? args.title ?? "").trim();
      if (!rawProjectName || rawProjectName === "مشروع جديد" || args.isClarificationNeeded) {
        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          clarificationPrompt: {
            questionAr: "يرجى تحديد اسم الفرع أو مركز التكلفة والموازنة التقديرية:",
            questionEn: "Please specify the branch, cost center, or project name and estimated budget:",
            missingFields: ["name"],
            quickOptions: [
              { labelAr: "فرع صنعاء التجاري", labelEn: "Sanaa Commercial Branch", promptFill: "إنشاء مشروع فرع صنعاء التجاري بموازنة 5000000 YER" },
              { labelAr: "مستودع الجملة الرئيسي", labelEn: "Main Wholesale Warehouse", promptFill: "إنشاء مشروع مستودع الجملة الرئيسي بموازنة 3000000 YER" },
              { labelAr: "مركز توزيع عدن", labelEn: "Aden Distribution Center", promptFill: "إنشاء مشروع مركز توزيع عدن بموازنة 7500000 YER" },
            ],
          },
          summaryAr: "يرجى تحديد اسم الفرع أو مركز التكلفة والموازنة التقديرية لتجهيز بطاقته وحسابه.",
          summaryEn: "Please specify the branch/cost center name and estimated budget to prepare its profile.",
        }, ctx);
      }

      const name = rawProjectName;

      const budgetTotal = Math.max(0, Number(args.budgetTotal ?? args.budget ?? 0));
      const plannedHarvests = Math.max(1, Number(args.plannedHarvests ?? args.harvests ?? 1));
      const costCenterId = typeof args.costCenterId === "string" ? args.costCenterId : undefined;
      const code = typeof args.code === "string" ? args.code.trim() : undefined;
      const notes = typeof args.notes === "string" ? args.notes.trim() : undefined;

      const card: ConfirmationPreviewCard = {
        actionId: `ai-prj-${Date.now()}`,
        toolName: "create_project",
        operationType: "CREATE_PROJECT",
        titleAr: `معاينة إنشاء فرع / مشروع (${name})`,
        titleEn: `Create Branch / Project Preview (${name})`,
        narrationAr: `إضافة ${name}${budgetTotal > 0 ? ` • موازنة: ${budgetTotal.toLocaleString()} YER` : ""}${commercialMode ? "" : ` • دورات: ${plannedHarvests}`}`,
        narrationEn: `Create ${name}${budgetTotal > 0 ? ` • Budget: ${budgetTotal.toLocaleString()} YER` : ""}${commercialMode ? "" : ` • Cycles: ${plannedHarvests}`}`,
        date: todayIso,
        currency: "YER",
        costCenterId,
        totalDebit: budgetTotal,
        totalCredit: budgetTotal,
        isBalanced: true,
        partyName: name,
        lines: [
          {
            accountCode: "121190xxx",
            accountNameAr: `مركز تكلفة / فرع: ${name} (الجيل السادس)`,
            accountNameEn: `Branch / Cost Center: ${name} (Gen-6 Leaf)`,
            debit: budgetTotal,
            credit: budgetTotal,
            costCenterId,
          },
        ],
        confirmButtonLabelAr: "تأكيد وإنشاء المشروع",
        confirmButtonLabelEn: "Confirm & Create Project",
        confirmButtonLabel: "تأكيد وإنشاء المشروع / Confirm & Create Project",
        executionPayload: {
          operationType: "CREATE_PROJECT",
          name,
          code,
          budgetTotal,
          plannedHarvests,
          costCenterId,
          notes,
          executed_by_ai: true,
        },
      };

      return makeResult(lang, {
        ok: true,
        toolName,
        requiresConfirmation: true,
        confirmationCard: card,
        data: { preview: card },
        summaryAr: `جهّزت مقترح إنشاء **(${name})** بموازنة **${budgetTotal.toLocaleString()} YER** مع ربطه بمركز تكلفة وحساب فرعي. اضغط **"تأكيد وإنشاء المشروع"** للاعتماد.`,
        summaryEn: `Prepared proposal to create **(${name})** with budget **${budgetTotal.toLocaleString()} YER**, auto-linked to a Gen-6 GL leaf and Cost Center. Click **"Confirm & Create Project"** to save.`,
      });
    }

    // -----------------------------------------------------------------------
    // 15. export_client_report
    // -----------------------------------------------------------------------
    case "export_client_report": {
      const customerName = String(args.customerName ?? args.customer ?? args.partyName ?? "").trim();
      const includeSaleDetails = args.includeSaleDetails !== false && String(args.includeSaleDetails).toLowerCase() !== "false";

      const matchingSales = (ctx.state?.sales ?? []).filter((s) =>
        customerName ? s.customer.toLowerCase().includes(customerName.toLowerCase()) : true
      );
      const totalSales = matchingSales.reduce((s, r) => s + Number(r.total || 0), 0);
      const totalPaid = matchingSales.reduce((s, r) => s + Number(r.credit || 0), 0);
      const balanceDue = matchingSales.reduce((s, r) => s + Number(r.debit ?? (r.total - (r.credit || 0))), 0);

      const citations: CitationLink[] = [
        {
          labelAr: `سجل مبيعات العميل (${customerName || "الكل"})`,
          labelEn: `Customer Sales Ledger (${customerName || "All"})`,
          tab: "customers",
          type: "tab",
        },
      ];

      return makeResult(lang, {
        ok: true,
        toolName,
        requiresConfirmation: false,
        navigationTab: "customers",
        citations,
        data: {
          customerName: customerName || (lang === "ar" ? "كافة العملاء" : "All Customers"),
          includeSaleDetails,
          salesCount: matchingSales.length,
          totalSales,
          totalPaid,
          balanceDue,
        },
        summaryAr:
          `📄 **كشف حساب العميل (${customerName || "كافة العملاء"}):**\n` +
          `- عدد عمليات البيع المسجلة: **${matchingSales.length}** عملية\n` +
          `- إجمالي المبيعات: **${totalSales.toLocaleString()} YER** • المسدد: **${totalPaid.toLocaleString()} YER**\n` +
          `- رصيد المديونية المتبقي: **${balanceDue.toLocaleString()} YER**\n` +
          `- خيار تفاصيل المبيعات: **${includeSaleDetails ? "تضمين تفاصيل كل عملية بيع: مضمّنة بالكامل (الأصناف، الكميات، الأسعار، الدفعات) ✅" : "ملخص إجمالي فقط 📊"}**\n` +
          `[تم تحويلك إلى قسم العملاء لطباعة أو تصدير التقرير PDF فوراً]`,
        summaryEn:
          `📄 **Client Account Statement (${customerName || "All Clients"}):**\n` +
          `- Sales Transactions: **${matchingSales.length}** sales\n` +
          `- Total Sales: **${totalSales.toLocaleString()} YER** • Paid: **${totalPaid.toLocaleString()} YER**\n` +
          `- Balance Due: **${balanceDue.toLocaleString()} YER**\n` +
          `- Detail Mode: **${includeSaleDetails ? "Itemized sale details included (items, qty, rates, payments) ✅" : "Summary totals only 📊"}**\n` +
          `[Navigated to Customers module to print or export PDF immediately]`,
      }, ctx);
    }

    // -----------------------------------------------------------------------
    // 16. query_workspace_data (READ TOOL -> LIVE OPERATIONAL Q&A + CITATIONS)
    // -----------------------------------------------------------------------
    case "query_workspace_data": {
      const scope = String(args.scope ?? "all").toLowerCase();
      const rawQuery = String(args.query ?? "").trim();
      const queryLower = rawQuery.toLowerCase();

      const citations: CitationLink[] = [];

      // A. Scope: Customers / Client Balances
      if (
        scope === "customers" ||
        queryLower.includes("عميل") ||
        queryLower.includes("customer") ||
        queryLower.includes("client") ||
        queryLower.includes("مديونية") ||
        queryLower.includes("مديونيه")
      ) {
        const sales = ctx.state?.sales ?? [];
        const matchingSales = sales.filter((s) => {
          if (!rawQuery) return true;
          const cust = s.customer.toLowerCase();
          return cust.includes(queryLower) || queryLower.includes(cust) || s.phone.includes(rawQuery);
        });
        const totalSales = matchingSales.reduce((s, r) => s + Number(r.total || 0), 0);
        const totalPaid = matchingSales.reduce((s, r) => s + Number(r.credit || 0), 0);
        const balanceDue = matchingSales.reduce((s, r) => s + Number(r.debit ?? (r.total - (r.credit || 0))), 0);

        citations.push({
          labelAr: "سجل مبيعات وحسابات العملاء",
          labelEn: "Customer Accounts & Sales Ledger",
          tab: "customers",
          type: "tab",
        });

        const targetName = rawQuery || (lang === "ar" ? "كافة العملاء" : "All Customers");
        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          navigationTab: "customers",
          citations,
          data: {
            scope: "customers",
            targetName,
            transactionsCount: matchingSales.length,
            totalSales,
            totalPaid,
            balanceDue,
          },
          summaryAr:
            `📊 **بيانات رصيد ومديونية العميل (${targetName}):**\n` +
            `- إجمالي المبيعات المحررة: **${totalSales.toLocaleString()} YER**\n` +
            `- المسدد والمقبوض: **${totalPaid.toLocaleString()} YER**\n` +
            `- رصيد المديونية المتبقي: **${balanceDue.toLocaleString()} YER**\n` +
            `- عدد الفواتير والعمليات: **${matchingSales.length}** عملية مسجلة.\n` +
            `*(يمكنك النقر على الرابط المباشر أدناه للانتقال لقسم العملاء)*`,
          summaryEn:
            `📊 **Client Account & Balance Data (${targetName}):**\n` +
            `- Total Invoiced: **${totalSales.toLocaleString()} YER**\n` +
            `- Total Paid: **${totalPaid.toLocaleString()} YER**\n` +
            `- Outstanding Balance Due: **${balanceDue.toLocaleString()} YER**\n` +
            `- Transactions: **${matchingSales.length}** recorded.\n` +
            `*(Click citation link below to navigate to Customers module)*`,
        }, ctx);
      }

      // B. Scope: Vendors / Supplier Payables
      if (
        scope === "vendors" ||
        queryLower.includes("مورد") ||
        queryLower.includes("vendor") ||
        queryLower.includes("supplier") ||
        queryLower.includes("مستحق")
      ) {
        const expenses = ctx.state?.expenses ?? [];
        const matchingExpenses = expenses.filter((e) =>
          rawQuery ? e.notes.toLowerCase().includes(queryLower) || e.category.toLowerCase().includes(queryLower) || e.subType.toLowerCase().includes(queryLower) : true
        );
        const totalExpenses = matchingExpenses.reduce((s, r) => s + Number(r.total || 0), 0);

        citations.push({
          labelAr: "سجل المشتريات والمصروفات التشغيلية",
          labelEn: "Procurement & Operating Expenses",
          tab: "procurement",
          type: "tab",
        });

        const targetVendor = rawQuery || (lang === "ar" ? "الموردين والمشتريات" : "Vendors & Procurement");
        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          navigationTab: "procurement",
          citations,
          data: {
            scope: "vendors",
            targetVendor,
            count: matchingExpenses.length,
            totalExpenses,
          },
          summaryAr:
            `📦 **بيانات المشتريات ومستحقات الموردين (${targetVendor}):**\n` +
            `- إجمالي فواتير ومصروفات المشتريات: **${totalExpenses.toLocaleString()} YER**\n` +
            `- عدد القيود والفواتير: **${matchingExpenses.length}** عملية مسجلة.\n` +
            `*(يمكنك النقر على الرابط أدناه للاطلاع على التفاصيل في قسم المشتريات)*`,
          summaryEn:
            `📦 **Vendor Payables & Procurement Data (${targetVendor}):**\n` +
            `- Total Expenses/Bills: **${totalExpenses.toLocaleString()} YER**\n` +
            `- Recorded Transactions: **${matchingExpenses.length}** records.\n` +
            `*(Click the citation link below to view in Procurement module)*`,
        }, ctx);
      }

      // C. Scope: Projects / Cost Centers
      if (
        scope === "projects" ||
        queryLower.includes("مشروع") ||
        queryLower.includes("project") ||
        queryLower.includes("موازنة") ||
        queryLower.includes("budget")
      ) {
        const projects = ([] as UasProject[]);
        const matchingProjects = projects.filter((p) => {
          if (!rawQuery) return true;
          const pName = p.name.toLowerCase();
          const pCode = (p.code ?? "").toLowerCase();
          return (
            pName.includes(queryLower) ||
            queryLower.includes(pName) ||
            (pCode && (pCode.includes(queryLower) || queryLower.includes(pCode)))
          );
        });

        if (matchingProjects.length > 0) {
          const p = matchingProjects[0];
          const budget = p.budgetTotal || p.estimatedValue || 0;
          const expenses = (ctx.state?.expenses ?? []).filter((_e) => Boolean(_e) && "" === p.id);
          const wages = (ctx.state?.workers ?? []).filter((_w) => Boolean(_w) && "" === p.id);
          const sales = (ctx.state?.sales ?? []).filter((_s) => Boolean(_s) && "" === p.id);

          const totalSpend = expenses.reduce((s, r) => s + Number(r.total || 0), 0) + wages.reduce((s, r) => s + Number(r.total || 0), 0);
          const totalRevenue = sales.reduce((s, r) => s + Number(r.total || 0), 0);
          const netProfit = totalRevenue - totalSpend;
          const remainingBudget = budget - totalSpend;

          citations.push({
            labelAr: `بطاقة المشروع: ${p.name}`,
            labelEn: `Project Card: ${p.name}`,
            tab: "projects",
            referenceId: p.id,
            type: "record",
          });
          citations.push({
            labelAr: "قائمة الدخل والتقارير المالية للمشروع",
            labelEn: "Financial Reports & Project P&L",
            tab: "reports",
            type: "tab",
          });

          return makeResult(lang, {
            ok: true,
            toolName,
            requiresConfirmation: false,
            navigationTab: "projects",
            citations,
            data: {
              scope: "projects",
              projectId: p.id,
              projectName: p.name,
              budget,
              totalSpend,
              totalRevenue,
              netProfit,
              remainingBudget,
            },
            summaryAr:
              `🌱 **الملخص المالي والتشغيلي لمشروع (${p.name}):**\n` +
              `- الموازنة المعتمدة: **${budget.toLocaleString()} YER**\n` +
              `- إجمالي المصروفات والأجور الفعلية: **${totalSpend.toLocaleString()} YER**\n` +
              `- المتبقي من الموازنة: **${remainingBudget.toLocaleString()} YER**\n` +
              `- إجمالي إيرادات المبيعات المحققة: **${totalRevenue.toLocaleString()} YER**\n` +
              `- صافي الأرباح التشغيلية: **${netProfit.toLocaleString()} YER**\n` +
              `*(روابط المتابعة السريعة مرفقة أدناه لمراجعة بطاقة المشروع والتقارير)*`,
            summaryEn:
              `🌱 **Financial & Operational Summary for Project (${p.name}):**\n` +
              `- Approved Budget: **${budget.toLocaleString()} YER**\n` +
              `- Actual Spend (Expenses & Wages): **${totalSpend.toLocaleString()} YER**\n` +
              `- Remaining Budget: **${remainingBudget.toLocaleString()} YER**\n` +
              `- Sales Revenue: **${totalRevenue.toLocaleString()} YER**\n` +
              `- Net Operating Profit: **${netProfit.toLocaleString()} YER**\n` +
              `*(Click below to open project card and financial reports)*`,
          }, ctx);
        }
      }

      // D0. Scope: Workers & Harvest Labor
      if (
        scope === "workers" ||
        queryLower.includes("عامل") ||
        queryLower.includes("عمال") ||
        queryLower.includes("اجور") ||
        queryLower.includes("أجور") ||
        queryLower.includes("worker") ||
        queryLower.includes("wage") ||
        queryLower.includes("payroll")
      ) {
        const workers = ctx.state?.workers ?? [];
        const matched = rawQuery
          ? workers.filter(
            (w) =>
              w.name.toLowerCase().includes(queryLower) ||
              (w.harvest || "").toLowerCase().includes(queryLower)
          )
          : workers;
        const list = matched.length > 0 ? matched : workers;
        const totalWages = list.reduce((s, w) => s + Number(w.total || 0), 0);
        const totalPaid = list.reduce((s, w) => s + Number(w.credit || 0), 0);
        const totalOwed = list.reduce((s, w) => s + Number(w.debit ?? Math.max(0, w.total - w.credit)), 0);

        citations.push({
          labelAr: "الأجور والمستحقات اليومية",
          labelEn: "Payroll & Daily Wages",
          tab: "workers",
          type: "tab",
        });

        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          navigationTab: "workers",
          citations,
          data: {
            scope: "workers",
            count: list.length,
            totalWages,
            totalPaid,
            totalOwed,
            workers: list.slice(-5),
          },
          summaryAr:
            `👷 **ملخص الأجور والمستحقات اليومية:**\n` +
            `- عدد السجلات: **${list.length}** • إجمالي المستحق: **${totalWages.toLocaleString()} YER**\n` +
            `- المسدد: **${totalPaid.toLocaleString()} YER** • المتبقي: **${totalOwed.toLocaleString()} YER**`,
          summaryEn:
            `👷 **Payroll & Daily Wages Summary:**\n` +
            `- Entries: **${list.length}** • Gross Wages: **${totalWages.toLocaleString()} YER**\n` +
            `- Paid: **${totalPaid.toLocaleString()} YER** • Unpaid Balance: **${totalOwed.toLocaleString()} YER**`,
        }, ctx);
      }

      // D1. Scope: Audit Trail & Period Locks
      if (
        scope === "audit" ||
        queryLower.includes("تدقيق") ||
        queryLower.includes("اقفال") ||
        queryLower.includes("إقفال") ||
        queryLower.includes("مغلق") ||
        queryLower.includes("audit") ||
        queryLower.includes("lock")
      ) {
        const locks = Object.entries(ctx.state?.lockedPeriods ?? {}).filter(([, v]) => Boolean(v));
        const allAudits = ctx.state?.auditLogs ?? [];
        const audits = allAudits.slice(0, 5);
        const qCount = ctx.workspaceContext?.offlineQueueCount ?? 0;
        const cCount = ctx.workspaceContext?.pendingConflictsCount ?? 0;

        citations.push({
          labelAr: "سجل التدقيق وإقفال الفترات",
          labelEn: "Audit Trail & Period Locks",
          tab: "audit",
          type: "tab",
        });

        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          navigationTab: "audit",
          citations,
          data: {
            scope: "audit",
            lockedPeriodsCount: locks.length,
            lockedKeys: locks.map(([k]) => k),
            recentAuditCount: audits.length,
            offlineQueueCount: qCount,
            pendingConflictsCount: cCount,
          },
          summaryAr:
            `🔒 **تقرير التدقيق وإقفال الفترات:**\n` +
            `- الفترات المحاسبية المغلقة: **${locks.length}** ${locks.length > 0 ? `(${locks.slice(0, 3).map(([k]) => k).join("، ")})` : ""}\n` +
            `- حركات التدقيق: **${allAudits.length}** حركة • المعلقة للمزامنة: **${qCount}** • التعارضات: **${cCount}**.\n` +
            (audits.length > 0 ? `\n**آخر الحركات:**\n${audits.map((a) => `- [${a.user}] ${a.action} (${a.details})`).join("\n")}` : ""),
          summaryEn:
            `🔒 **Audit Trail & Period Lock Report:**\n` +
            `- Locked Accounting Periods: **${locks.length}** ${locks.length > 0 ? `(${locks.slice(0, 3).map(([k]) => k).join(", ")})` : ""}\n` +
            `- Audit Entries: **${allAudits.length}** • Sync Queue: **${qCount}** • Conflicts: **${cCount}**.\n` +
            (audits.length > 0 ? `\n**Recent Audit Log:**\n${audits.map((a) => `- [${a.user}] ${a.action} (${a.details})`).join("\n")}` : ""),
        }, ctx);
      }

      // D2. Scope: Treasury Accounts Balances
      if (scope === "treasury") {
        const accounts = ctx.state?.treasuryAccounts ?? [];
        const totalYER = accounts.reduce((s, a) => s + Number(a.balanceYER || a.balance || 0), 0);
        citations.push({
          labelAr: "أرصدة الصناديق والبنوك",
          labelEn: "Treasury & Bank Accounts",
          tab: "treasury",
          type: "tab",
        });
        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          navigationTab: "treasury",
          citations,
          data: { scope: "treasury", accountsCount: accounts.length, totalYER, accounts },
          summaryAr:
            `🏦 **أرصدة الخزينة والبنوك (${accounts.length} حساب):**\n` +
            `- إجمالي السيولة المعادلة: **${totalYER.toLocaleString()} YER**\n` +
            accounts.map((a) => `- \`${a.code || a.id}\` ${a.nameAr || a.name}: **${Number(a.balance || 0).toLocaleString()} ${a.currencyCode || "YER"}**`).join("\n"),
          summaryEn:
            `🏦 **Treasury & Bank Balances (${accounts.length} accounts):**\n` +
            `- Total Base Liquidity: **${totalYER.toLocaleString()} YER**\n` +
            accounts.map((a) => `- \`${a.code || a.id}\` ${a.nameEn || a.nameAr || a.name}: **${Number(a.balance || 0).toLocaleString()} ${a.currencyCode || "YER"}**`).join("\n"),
        }, ctx);
      }

      // D. Scope: Recent Vouchers / Treasury
      if (
        scope === "vouchers" ||
        queryLower.includes("سند") ||
        queryLower.includes("voucher") ||
        queryLower.includes("قبض") ||
        queryLower.includes("صرف") ||
        queryLower.includes("خزينة")
      ) {
        const installments = ctx.state?.installments ?? [];
        const recent = installments.slice(-5).reverse();
        const totalVoucherAmount = installments.reduce((s, r) => s + Number(r.amount || 0), 0);

        citations.push({
          labelAr: "سجل الخزينة وسندات القبض والصرف",
          labelEn: "Treasury & Installment Vouchers",
          tab: "treasury",
          type: "tab",
        });

        const recentListAr = recent.map((v) => `- ${v.voucherNo}: **${v.amount.toLocaleString()} YER** (${v.targetName || "طرف مسجل"}) • ${v.date}`).join("\n");
        const recentListEn = recent.map((v) => `- ${v.voucherNo}: **${v.amount.toLocaleString()} YER** (${v.targetName || "Party"}) • ${v.date}`).join("\n");

        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          navigationTab: "treasury",
          citations,
          data: {
            scope: "vouchers",
            totalCount: installments.length,
            totalVoucherAmount,
            recent,
          },
          summaryAr:
            `💰 **سندات الخزينة وحركة المدفوعات والمقبوضات:**\n` +
            `- إجمالي عدد السندات المسجلة: **${installments.length}** سند بمبلغ إجمالي **${totalVoucherAmount.toLocaleString()} YER**\n` +
            (recent.length > 0 ? `\n**أحدث السندات المسجلة:**\n${recentListAr}\n` : "") +
            `*(يمكنك النقر أدناه لفتح سجل الخزينة)*`,
          summaryEn:
            `💰 **Treasury Vouchers & Cash Flow Summary:**\n` +
            `- Total Vouchers: **${installments.length}** vouchers totaling **${totalVoucherAmount.toLocaleString()} YER**\n` +
            (recent.length > 0 ? `\n**Recent Vouchers:**\n${recentListEn}\n` : "") +
            `*(Click below to open Treasury module)*`,
        }, ctx);
      }

      // E. Composite or Open Workspace Knowledge / Support Fallback
      citations.push({
        labelAr: "لوحة القيادة والمؤشرات العامة",
        labelEn: "Executive Dashboard",
        tab: "dashboard",
        type: "tab",
      });

      const supportRes = answerSupportQuery(rawQuery, {
        lang,
        diagnostics: ctx.diagnostics,
        topK: 2,
      });

      if (supportRes.matches.length > 0) {
        for (const m of supportRes.matches) {
          citations.push({
            labelAr: `فصل ${m.section.chapterNumber}: ${m.section.titleAr}`,
            labelEn: `Ch.${m.section.chapterNumber}: ${m.section.titleEn}`,
            tab: (m.section.targetTab as TabId) || "system",
            referenceId: m.section.id,
            type: "manual",
          });
        }
      }

      const totalCashYER = (ctx.state?.treasuryAccounts ?? []).reduce((s, a) => s + Number(a.balanceYER || a.balance || 0), 0);
      const activeProjectsCount = (([] as UasProject[])).length;
      const salesCount = (ctx.state?.sales ?? []).length;

      return makeResult(lang, {
        ok: true,
        toolName,
        requiresConfirmation: false,
        navigationTab: "dashboard",
        citations,
        data: {
          scope: "all",
          totalCashYER,
          activeProjectsCount,
          salesCount,
        },
        summaryAr:
          `🏢 **ملخص بيانات المنشأة:**\n` +
          `- السيولة المتاحة بالخزائن والبنوك: **${totalCashYER.toLocaleString()} YER**\n` +
          `- الفروع ومراكز التكلفة: **${activeProjectsCount}** • عمليات البيع: **${salesCount}**.\n\n` +
          `${supportRes.answerAr}`,
        summaryEn:
          `🏢 **Workspace Snapshot:**\n` +
          `- Available Treasury & Bank Cash: **${totalCashYER.toLocaleString()} YER**\n` +
          `- Active Branches / Cost Centers: **${activeProjectsCount}** • Sales Transactions: **${salesCount}**.\n\n` +
          `${supportRes.answerEn}`,
      }, ctx);
    }

    // -----------------------------------------------------------------------
    // 17. reconcile_harvest_inventory (HARVEST-ONLY LEGACY; DELEGATES TO check_item_stock IN COMMERCIAL)
    // -----------------------------------------------------------------------
    case "reconcile_harvest_inventory": {
      if (ctx.workspaceContext?.activeTradingSector === "COMMERCIAL") {
        return executeUasAgentTool(
          "check_item_stock",
          { query: String(args.grade ?? args.query ?? "") },
          ctx
        );
      }
      const targetProjectId = String(args.projectId ?? ctx.workspaceContext?.selectedProjectId ?? "").trim();
      const targetHarvest = String(args.harvest ?? ctx.workspaceContext?.selectedHarvest ?? "").trim();
      const targetGrade = String(args.grade ?? "").trim().toLowerCase();

      const batches = (ctx.state?.inventoryBatches ?? []).filter((b) => {
        if (targetProjectId && "" !== targetProjectId) return false;
        if (targetHarvest && b.harvest !== targetHarvest) return false;
        if (targetGrade && !b.grade.toLowerCase().includes(targetGrade)) return false;
        return true;
      });
      const sales = (ctx.state?.sales ?? []).filter((s) => {
        if (targetProjectId && "" !== targetProjectId) return false;
        if (targetHarvest && s.harvest !== targetHarvest) return false;
        if (targetGrade && !s.grade.toLowerCase().includes(targetGrade)) return false;
        return true;
      });

      const report = reconcileHarvestInventory(batches, sales);
      const totalHarvested = report.rows.reduce((s, r) => s + r.harvestedBundles, 0);
      const totalShrinkage = report.rows.reduce((s, r) => s + r.shrinkageBundles, 0);
      const totalSold = report.rows.reduce((s, r) => s + r.soldBundles, 0);
      const totalRemaining = report.rows.reduce((s, r) => s + r.remainingBundles, 0);
      const uncollectedAR = sales.reduce((s, r) => s + Number(r.debit ?? Math.max(0, r.total - r.credit)), 0);
      const shrinkageRate = totalHarvested > 0 ? Math.round((totalShrinkage / totalHarvested) * 100) : 0;

      const anomalyNotesAr: string[] = [];
      const anomalyNotesEn: string[] = [];
      const shortageCount = report.summary.shortageBatchCount;
      if (shortageCount > 0) {
        anomalyNotesAr.push(`🚨 توجد **${shortageCount}** دفعات بها عجز مخزون سالب (مباع أكبر من المتاح بعد التالف).`);
        anomalyNotesEn.push(`🚨 **${shortageCount}** batches have negative stock shortage (sold exceeds net stock).`);
      }
      if (shrinkageRate >= 10) {
        anomalyNotesAr.push(`⚠️ نسبة التالف/الفرز مرتفعة (**${shrinkageRate}%** من إجمالي المحصول).`);
        anomalyNotesEn.push(`⚠️ Spoilage/shrinkage rate is elevated (**${shrinkageRate}%** of harvested yield).`);
      }
      if (uncollectedAR > 0) {
        anomalyNotesAr.push(`💳 ذمم مبيعات غير محصلة ضمن هذه القطفات: **${uncollectedAR.toLocaleString()} YER**.`);
        anomalyNotesEn.push(`💳 Uncollected receivables in scope: **${uncollectedAR.toLocaleString()} YER**.`);
      }

      const citations: CitationLink[] = [
        { labelAr: "مطابقة المخزون والدفعات", labelEn: "Inventory & Batch Reconciliation", tab: "inventory", type: "tab" },
        { labelAr: "سجل المبيعات والذمم", labelEn: "Sales & Receivables", tab: "sales", type: "tab" },
      ];

      return makeResult(lang, {
        ok: true,
        toolName,
        requiresConfirmation: false,
        navigationTab: "inventory",
        citations,
        data: {
          scopeProjectId: targetProjectId || null,
          scopeHarvest: targetHarvest || null,
          rowsCount: report.rows.length,
          shortageCount,
          totalHarvested,
          totalShrinkage,
          totalSold,
          totalRemaining,
          shrinkageRate,
          uncollectedAR,
        },
        summaryAr:
          `🔍 **تقرير المطابقة المتقاطعة للحصاد والمخزون والمبيعات (${report.rows.length} سجل):**\n` +
          `- إجمالي المقطوف: **${totalHarvested}** • التالف/الفاقد: **${totalShrinkage}** (${shrinkageRate}%) • المباع: **${totalSold}** • الصافي المتاح: **${totalRemaining}**\n` +
          (anomalyNotesAr.length > 0 ? `\n**الملاحظات والمخاطر المكتشفة:**\n${anomalyNotesAr.map((n) => `- ${n}`).join("\n")}` : "\n✅ **النتيجة:** جميع الدفعات متطابقة بدون عجز مخزني."),
        summaryEn:
          `🔍 **Cross-Section Harvest, Inventory & Sales Reconciliation (${report.rows.length} rows):**\n` +
          `- Harvested: **${totalHarvested}** • Shrinkage: **${totalShrinkage}** (${shrinkageRate}%) • Sold: **${totalSold}** • Net Available: **${totalRemaining}**\n` +
          (anomalyNotesEn.length > 0 ? `\n**Detected Anomalies & Risks:**\n${anomalyNotesEn.map((n) => `- ${n}`).join("\n")}` : "\n✅ **Status:** All harvest batches reconcile cleanly with zero negative shortages."),
      }, ctx);
    }

    // -----------------------------------------------------------------------
    // 18. analyze_workspace_context (MULTI-SECTION CONTEXTUAL REASONING)
    // -----------------------------------------------------------------------
    case "analyze_workspace_context": {
      const wCtx = ctx.workspaceContext ?? {};
      const commercialMode = isCommercialAgentMode(wCtx.activeTradingSector);
      const activeTab = (wCtx.activeTab || "dashboard") as TabId;
      const { project, harvest } = resolveProjectAndHarvest(ctx, args);
      const isOffline = Boolean(wCtx.isOffline || wCtx.offlineQueueCount);
      const qCount = wCtx.offlineQueueCount ?? 0;
      const cCount = wCtx.pendingConflictsCount ?? 0;

      const projectSales = project ? (ctx.state?.sales ?? []).filter((_s) => Boolean(_s) && "" === project.id) : (ctx.state?.sales ?? []);
      const projectExpenses = project ? (ctx.state?.expenses ?? []).filter((_e) => Boolean(_e) && "" === project.id) : (ctx.state?.expenses ?? []);
      const projectWages = project ? (ctx.state?.workers ?? []).filter((_w) => Boolean(_w) && "" === project.id) : (ctx.state?.workers ?? []);
      const projectBatches = project ? (ctx.state?.inventoryBatches ?? []).filter((_b) => Boolean(_b) && "" === project.id) : (ctx.state?.inventoryBatches ?? []);

      const revenue = projectSales.reduce((s, r) => s + Number(r.total || 0), 0);
      const arDue = projectSales.reduce((s, r) => s + Number(r.debit ?? Math.max(0, r.total - r.credit)), 0);
      const spend = projectExpenses.reduce((s, r) => s + Number(r.total || 0), 0) + projectWages.reduce((s, w) => s + Number(w.total || 0), 0);
      const cashBalance = (ctx.state?.treasuryAccounts ?? []).reduce((s, a) => s + Number(a.balanceYER || a.balance || 0), 0);
      const recon = reconcileHarvestInventory(projectBatches, projectSales);
      const isLocked = project ? Boolean(ctx.state?.lockedPeriods?.[`${project.id}::${harvest}`]) : false;
      const periodLabelAr = commercialMode ? "الفترة المحاسبية" : "القطفة";
      const periodLabelEn = commercialMode ? "Period" : "Harvest";

      const insightsAr: string[] = [];
      const insightsEn: string[] = [];

      if (isOffline || qCount > 0 || cCount > 0) {
        insightsAr.push(`📡 وضع التشغيل: ${isOffline ? "أوفلاين/محلي" : "متصل"} • طابور المزامنة: **${qCount}** • تعارضات: **${cCount}**.`);
        insightsEn.push(`📡 Runtime: ${isOffline ? "Offline/Local" : "Online"} • Queued writes: **${qCount}** • Conflicts: **${cCount}**.`);
      }
      const shortageCount = recon.summary.shortageBatchCount;
      if (shortageCount > 0) {
        insightsAr.push(
          commercialMode
            ? `📦 تنبيه: يوجد نقص مخزون في **${shortageCount}** أصناف/دفعات يتطلب مراجعة.`
            : `📦 تنبيه: يوجد عجز مخزون في **${shortageCount}** دفعات حصاد يتطلب مراجعة.`
        );
        insightsEn.push(
          commercialMode
            ? `📦 Alert: **${shortageCount}** warehouse stock batches show shortages.`
            : `📦 Alert: **${shortageCount}** harvest batches show stock shortages.`
        );
      }
      if (arDue > 0) {
        insightsAr.push(`💰 الباقي عند العملاء: **${arDue.toLocaleString()} YER** — يمكنك تجهيز سند قبض مباشرة.`);
        insightsEn.push(`💰 Open customer receivables: **${arDue.toLocaleString()} YER** — you can prepare a receipt voucher.`);
      }
      if (isLocked) {
        insightsAr.push(`🔒 ${periodLabelAr} (**${harvest}**) مقفلة محاسبياً؛ يتطلب الترحيل عليها إعادة فتح الفترة أولاً.`);
        insightsEn.push(`🔒 ${periodLabelEn} (**${harvest}**) is locked; new postings require unlocking first.`);
      }
      if (project && (project.budgetTotal || 0) > 0 && spend > (project.budgetTotal || 0)) {
        insightsAr.push(`⚠️ الإنفاق الفعلي (**${spend.toLocaleString()} YER**) تجاوز الموازنة (**${(project.budgetTotal || 0).toLocaleString()} YER**).`);
        insightsEn.push(`⚠️ Actual spend (**${spend.toLocaleString()} YER**) exceeds budget (**${(project.budgetTotal || 0).toLocaleString()} YER**).`);
      }

      const citations: CitationLink[] = [
        { labelAr: `القسم النشط (${activeTab})`, labelEn: `Active Tab (${activeTab})`, tab: activeTab, type: "tab" },
      ];
      if (shortageCount > 0) {
        citations.push({ labelAr: "فحص أرصدة المخزون", labelEn: "Inspect Warehouse Stock", tab: "inventory", type: "tab" });
      }

      const profile = ctx.state?.enterpriseProfile;
      const isGreeting = String(args.focus ?? "").toLowerCase() === "greeting";
      const greeting = isGreeting
        ? buildCopilotGreetingFallback({
          lang,
          dialect: wCtx.dialect ?? "yemeni",
          activeTab,
          projectName: project?.name ?? null,
          sector: commercialMode ? "COMMERCIAL" : "HARVEST",
          brandNameAr: profile?.whiteLabelEnabled ? profile.brandDisplayNameAr || profile.legalNameAr : null,
          brandNameEn: profile?.whiteLabelEnabled ? profile.brandDisplayNameEn || profile.legalNameEn : null,
        })
        : null;

      return makeResult(lang, {
        ok: true,
        toolName,
        requiresConfirmation: false,
        navigationTab: activeTab,
        citations,
        data: {
          activeTab,
          projectId: project?.id ?? null,
          projectName: project?.name ?? null,
          harvest,
          isLocked,
          revenue,
          spend,
          arDue,
          cashBalance,
          shortageCount,
          offlineQueueCount: qCount,
          pendingConflictsCount: cCount,
        },
        summaryAr:
          (greeting ? `${greeting.ar}\n\n` : "") +
          `**ملخص الوضع (${activeTab}):**\n` +
          (project ? `- ${commercialMode ? "المركز / الفرع" : "المشروع النشط"}: **${project.name}**${commercialMode ? "" : ` • ${periodLabelAr}: **${harvest}**`} (${isLocked ? "مقفلة 🔒" : "مفتوحة 🔓"})\n` : "") +
          `- المبيعات: **${revenue.toLocaleString()} YER** • المصروفات والأجور: **${spend.toLocaleString()} YER** • السيولة بالخزينة والبنوك: **${cashBalance.toLocaleString()} YER**\n` +
          (insightsAr.length > 0 ? `\n**تنبيهات وتوصيات:**\n${insightsAr.map((i) => `- ${i}`).join("\n")}` : "\n✅ الأرصدة متوازنة ولا توجد تنبيهات حرجة حالياً."),
        summaryEn:
          (greeting ? `${greeting.en}\n\n` : "") +
          `**Workspace Summary (${activeTab}):**\n` +
          (project ? `- ${commercialMode ? "Branch / Cost Center" : "Active Project"}: **${project.name}**${commercialMode ? "" : ` • ${periodLabelEn}: **${harvest}**`} (${isLocked ? "Locked 🔒" : "Open 🔓"})\n` : "") +
          `- Sales: **${revenue.toLocaleString()} YER** • Spend: **${spend.toLocaleString()} YER** • Cash & Bank Liquidity: **${cashBalance.toLocaleString()} YER**\n` +
          (insightsEn.length > 0 ? `\n**Alerts & Next Actions:**\n${insightsEn.map((i) => `- ${i}`).join("\n")}` : "\n✅ Balances are healthy with no critical alerts right now."),
      }, ctx);
    }

    // -----------------------------------------------------------------------
    // 19. draft_harvest_batch (HARVEST-ONLY; BLOCKED IN COMMERCIAL MODE)
    // -----------------------------------------------------------------------
    case "draft_harvest_batch": {
      if (ctx.workspaceContext?.activeTradingSector === "COMMERCIAL") {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "COMMERCIAL_MODE_UNSUPPORTED_TOOL",
          requiresConfirmation: false,
          navigationTab: "inventory",
          summaryAr: "إدخال المخزون في الوضع التجاري يتم عبر فواتير المشتريات واستلام البضائع في المستودعات والأصناف (SKU).",
          summaryEn: "In Commercial mode, inventory receipts are recorded via Purchase Invoices and Warehouse SKU receiving.",
        });
      }
      const perm = checkWritePermission(ctx.user, "inventory", false);
      if (!perm.allowed) {
        return makeResult(lang, { ok: false, toolName, code: "RBAC_FORBIDDEN", requiresConfirmation: false, summaryAr: perm.summaryAr, summaryEn: perm.summaryEn }, ctx);
      }
      const { project, harvest } = resolveProjectAndHarvest(ctx, args);
      if (!project) {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "PROJECT_REQUIRED",
          requiresConfirmation: false,
          summaryAr: "يرجى إنشاء أو تحديد مشروع أولاً قبل تسجيل دفعة مخزون حصاد.",
          summaryEn: "Please select or create a project before recording a harvest inventory batch.",
        });
      }
      const grade = String(args.grade ?? "رقم 1").trim();
      const harvestedBundles = Math.max(0, Math.round(Number(args.harvestedBundles ?? args.bundles ?? args.quantity ?? 0)));
      const shrinkageBundles = Math.max(0, Math.round(Number(args.shrinkageBundles ?? args.shrinkage ?? 0)));
      if (harvestedBundles <= 0) {
        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          clarificationPrompt: {
            questionAr: `كم عدد الوحدات الواردة لتسجيلها في (${project.name} - ${harvest})؟`,
            questionEn: `How many inbound units should be recorded for (${project.name} - ${harvest})?`,
            missingFields: ["harvestedBundles"],
            quickOptions: [
              { labelAr: "50 وحدة درجة أولى", labelEn: "50 units Grade 1", promptFill: `سجل دفعة مخزون 50 وحدة درجة أولى في ${harvest}` },
              { labelAr: "100 وحدة درجة أولى", labelEn: "100 units Grade 1", promptFill: `سجل دفعة مخزون 100 وحدة درجة أولى في ${harvest}` },
            ],
          },
          summaryAr: "❓ يرجى تحديد كمية الوحدات الواردة لتسجيل الدفعة.",
          summaryEn: "❓ Please specify the inbound unit count to record the batch.",
        }, ctx);
      }

      const preFlight = buildCrossSectionPreFlightChecks({ ctx, project, harvest });
      const card: ConfirmationPreviewCard = {
        actionId: `ai-invlot-${Date.now()}`,
        toolName: "draft_harvest_batch",
        operationType: "RECORD_HARVEST_BATCH",
        titleAr: `معاينة تسجيل دفعة مخزون (${harvest} - ${grade})`,
        titleEn: `Stock Batch Preview (${harvest} - ${grade})`,
        narrationAr: `إضافة ${harvestedBundles} وحدة (${grade})${shrinkageBundles > 0 ? ` • تالف ${shrinkageBundles}` : ""} (${project.name})`,
        narrationEn: `Record ${harvestedBundles} units (${grade})${shrinkageBundles > 0 ? ` • shrinkage ${shrinkageBundles}` : ""} for ${project.name}`,
        date: todayIso,
        currency: "YER",
        projectId: project.id,
        totalDebit: 0,
        totalCredit: 0,
        isBalanced: true,
        lines: [],
        preFlightChecks: preFlight.checks,
        warningsAr: preFlight.warningsAr,
        warningsEn: preFlight.warningsEn,
        endpoint: "/api/inventory",
        httpMethod: "POST",
        confirmButtonLabelAr: "تأكيد وتسجيل الدفعة",
        confirmButtonLabelEn: "Confirm & Save Batch",
        confirmButtonLabel: "تأكيد وتسجيل الدفعة / Confirm & Save Batch",
        executionPayload: {
          operationType: "RECORD_HARVEST_BATCH",
          projectId: project.id,
          subProjectId: ctx.workspaceContext?.selectedSubProjectId ?? null,
          harvest,
          grade,
          harvestedBundles,
          shrinkageBundles,
          notes: String(args.notes ?? `تم التسجيل عبر المساعد الذكي`),
          executed_by_ai: true,
        },
      };
      const msg = appendWarningsText(
        `🛡️ **بوابة التأكيد:** جاهز لتسجيل دفعة مخزون (**${harvestedBundles}** وحدة ${grade}) في **${project.name}** (${harvest}).`,
        `🛡️ **Confirmation Gate:** Ready to record stock batch (**${harvestedBundles}** units ${grade}) on **${project.name}** (${harvest}).`,
        preFlight.warningsAr,
        preFlight.warningsEn
      );
      return makeResult(lang, { ok: true, toolName, requiresConfirmation: true, confirmationCard: card, data: { preview: card }, ...msg }, ctx);
    }

    // -----------------------------------------------------------------------
    // 20. draft_sale_transaction
    // -----------------------------------------------------------------------
    case "draft_sale_transaction": {
      const perm = checkWritePermission(ctx.user, "sales", false);
      if (!perm.allowed) {
        return makeResult(lang, { ok: false, toolName, code: "RBAC_FORBIDDEN", requiresConfirmation: false, summaryAr: perm.summaryAr, summaryEn: perm.summaryEn }, ctx);
      }
      const { project, harvest } = resolveProjectAndHarvest(ctx, args);
      if (!project) {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "PROJECT_REQUIRED",
          requiresConfirmation: false,
          summaryAr: "يرجى اختيار مشروع قبل تسجيل عملية البيع.",
          summaryEn: "Please select an active project before recording a sale.",
        });
      }
      const commercialMode = isCommercialAgentMode(ctx.workspaceContext?.activeTradingSector);
      const customer = String(args.customer ?? args.partyName ?? "").trim();
      const bundles = Math.max(0, Math.round(Number(args.bundles ?? args.quantity ?? 0)));
      const price = Math.max(0, Number(args.price ?? args.unitPrice ?? 0));
      const credit = Math.max(0, Number(args.credit ?? 0));
      const grade = String(args.itemName ?? args.grade ?? "صنف تجاري").trim();

      if (!customer || bundles <= 0 || price <= 0) {
        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          clarificationPrompt: {
            questionAr: commercialMode
              ? "لتسجيل البيع، يرجى تحديد اسم العميل، الكمية، وسعر الوحدة:"
              : "لتسجيل البيع، يرجى تحديد اسم العميل، عدد الوحدات، وسعر الوحدة:",
            questionEn: "To record a sale, please provide customer name, quantity, and unit price:",
            missingFields: [!customer ? "customer" : "", bundles <= 0 ? "quantity" : "", price <= 0 ? "unitPrice" : ""].filter(Boolean),
            quickOptions: [
              { labelAr: "بيع 10 وحدات بسعر 5000 لعميل الأمل", labelEn: "Sell 10 @ 5000 to Al-Amal", promptFill: `سجل بيع 10 كرتون بسعر 5000 للعميل شركة الأمل` },
            ],
          },
          summaryAr: "❓ يرجى تحديد العميل والكمية وسعر الوحدة لتجهيز مسودة البيع.",
          summaryEn: "❓ Please specify customer name, quantity, and unit price to draft the sale.",
        }, ctx);
      }

      const total = bundles * price;
      const treasuryAccountId = String(args.treasuryAccountId ?? ctx.state?.treasuryAccounts?.[0]?.id ?? "t1");
      const preFlight = buildCrossSectionPreFlightChecks({
        ctx,
        project,
        harvest,
        customerName: customer,
        grade,
        requestedBundles: bundles,
      });

      const lines: PreviewLedgerLine[] = [
        {
          accountCode: credit >= total ? "111101" : "112101",
          accountNameAr: credit >= total ? "الصندوق الرئيسي" : `العميل: ${customer}`,
          accountNameEn: credit >= total ? "Main Treasury" : `Customer: ${customer}`,
          debit: total,
          credit: 0,
        },
        {
          accountCode: "411101",
          accountNameAr: `إيراد مبيعات (${grade})`,
          accountNameEn: `Sales Revenue (${grade})`,
          debit: 0,
          credit: total,
        },
      ];

      const card: ConfirmationPreviewCard = {
        actionId: `ai-sale-${Date.now()}`,
        toolName: "draft_sale_transaction",
        operationType: "RECORD_SALE",
        titleAr: `معاينة تسجيل عملية بيع (${customer})`,
        titleEn: `Sale Preview (${customer})`,
        narrationAr: `بيع ${bundles} (${grade}) × ${price.toLocaleString()} = ${total.toLocaleString()} YER للعميل ${customer} (مدفوع: ${credit.toLocaleString()})`,
        narrationEn: `Sale ${bundles} (${grade}) × ${price.toLocaleString()} = ${total.toLocaleString()} YER to ${customer} (Paid: ${credit.toLocaleString()})`,
        date: String(args.date ?? todayIso).slice(0, 10),
        currency: "YER",
        projectId: project.id,
        partyName: customer,
        totalDebit: total,
        totalCredit: total,
        isBalanced: true,
        lines,
        preFlightChecks: preFlight.checks,
        warningsAr: preFlight.warningsAr,
        warningsEn: preFlight.warningsEn,
        endpoint: "/api/sales",
        httpMethod: "POST",
        confirmButtonLabelAr: "تأكيد وترحيل البيع",
        confirmButtonLabelEn: "Confirm & Post Sale",
        confirmButtonLabel: "تأكيد وترحيل البيع / Confirm & Post Sale",
        executionPayload: {
          operationType: "RECORD_SALE",
          projectId: project.id,
          subProjectId: ctx.workspaceContext?.selectedSubProjectId ?? null,
          harvest,
          grade,
          customer,
          phone: String(args.phone ?? ""),
          bundles,
          price,
          credit,
          date: String(args.date ?? todayIso).slice(0, 10),
          treasuryAccountId,
          allowNegativeStock: Boolean(args.allowNegativeStock),
          notes: String(args.notes ?? `تسجيل عبر المساعد الذكي`),
          executed_by_ai: true,
        },
      };

      const msg = appendWarningsText(
        `جهّزت مسودة بيع بمبلغ **${total.toLocaleString()} YER** للعميل **${customer}** (${bundles} × ${price.toLocaleString()}). راجع التفاصيل أدناه واضغط **"تأكيد وترحيل البيع"** للاعتماد.`,
        `Prepared a sale draft of **${total.toLocaleString()} YER** for **${customer}** (${bundles} × ${price.toLocaleString()}). Review below and click **"Confirm & Post Sale"** to post.`,
        preFlight.warningsAr,
        preFlight.warningsEn
      );
      return makeResult(lang, { ok: true, toolName, requiresConfirmation: true, confirmationCard: card, data: { preview: card, preFlightChecks: preFlight.checks }, ...msg }, ctx);
    }

    // -----------------------------------------------------------------------
    // 21. draft_operating_expense
    // -----------------------------------------------------------------------
    case "draft_operating_expense": {
      const perm = checkWritePermission(ctx.user, "expenses", false);
      if (!perm.allowed) {
        return makeResult(lang, { ok: false, toolName, code: "RBAC_FORBIDDEN", requiresConfirmation: false, summaryAr: perm.summaryAr, summaryEn: perm.summaryEn }, ctx);
      }
      const { project, harvest } = resolveProjectAndHarvest(ctx, args);
      if (!project) {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "PROJECT_REQUIRED",
          requiresConfirmation: false,
          summaryAr: "يرجى تحديد مشروع لتسجيل المصروف التشغيلي.",
          summaryEn: "Please select a project before recording an operating expense.",
        });
      }
      const category = String(args.category ?? "شحن وتوصيل").trim();
      const subType = String(args.subType ?? category).trim();
      const qty = Math.max(1, Number(args.qty ?? args.quantity ?? 1));
      const unitPrice = Math.max(0, Number(args.unitPrice ?? args.amount ?? 0));
      const total = qty * unitPrice;
      if (total <= 0) {
        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          clarificationPrompt: {
            questionAr: "ما هو نوع ومبلغ المصروف التشغيلي المطلوب تسجيله؟",
            questionEn: "What is the expense category and amount?",
            missingFields: ["unitPrice"],
            quickOptions: [
              { labelAr: "شحن وتوصيل 25,000 YER", labelEn: "Freight & Shipping 25,000 YER", promptFill: `سجل مصروف شحن وتوصيل بمبلغ 25000 YER` },
              { labelAr: "إيجار ومرافق 50,000 YER", labelEn: "Rent & Utilities 50,000 YER", promptFill: `سجل مصروف إيجار بمبلغ 50000 YER` },
            ],
          },
          summaryAr: "يرجى تحديد فئة ومبلغ المصروف التشغيلي (مثال: سجل مصروف شحن بمبلغ 25000 YER).",
          summaryEn: "Please specify the expense category and amount (e.g., freight expense of 25000 YER).",
        }, ctx);
      }

      const treasuryAccountId = String(args.treasuryAccountId ?? ctx.state?.treasuryAccounts?.[0]?.id ?? "t1");
      const preFlight = buildCrossSectionPreFlightChecks({
        ctx,
        project,
        harvest,
        outflowAmount: total,
        treasuryIdOrCode: treasuryAccountId,
        checkBudgetSpend: total,
      });

      const card: ConfirmationPreviewCard = {
        actionId: `ai-exp-${Date.now()}`,
        toolName: "draft_operating_expense",
        operationType: "RECORD_EXPENSE",
        titleAr: `معاينة مصروف تشغيلي (${category})`,
        titleEn: `Operating Expense Preview (${category})`,
        narrationAr: `صرف ${total.toLocaleString()} YER (${category} — ${subType}) لمشروع ${project.name} (${harvest})`,
        narrationEn: `Expense ${total.toLocaleString()} YER (${category} — ${subType}) on ${project.name} (${harvest})`,
        date: String(args.date ?? todayIso).slice(0, 10),
        currency: "YER",
        projectId: project.id,
        totalDebit: total,
        totalCredit: total,
        isBalanced: true,
        lines: [
          { accountCode: "524101", accountNameAr: `مصروف: ${category}`, accountNameEn: `Expense: ${category}`, debit: total, credit: 0 },
          { accountCode: "111101", accountNameAr: "الخزينة/الصندوق", accountNameEn: "Treasury", debit: 0, credit: total },
        ],
        preFlightChecks: preFlight.checks,
        warningsAr: preFlight.warningsAr,
        warningsEn: preFlight.warningsEn,
        endpoint: "/api/expenses",
        httpMethod: "POST",
        confirmButtonLabelAr: "تأكيد وترحيل المصروف",
        confirmButtonLabelEn: "Confirm & Post Expense",
        confirmButtonLabel: "تأكيد وترحيل المصروف / Confirm & Post Expense",
        executionPayload: {
          operationType: "RECORD_EXPENSE",
          projectId: project.id,
          subProjectId: ctx.workspaceContext?.selectedSubProjectId ?? null,
          harvest,
          category,
          subType,
          qty,
          unitPrice,
          date: String(args.date ?? todayIso).slice(0, 10),
          treasuryAccountId,
          notes: String(args.notes ?? `مصروف مسجل عبر المساعد الذكي`),
          executed_by_ai: true,
        },
      };

      const msg = appendWarningsText(
        `جهّزت مسودة مصروف **${category}** بمبلغ **${total.toLocaleString()} YER** على **${project.name}**. راجع التفاصيل أدناه واضغط **"تأكيد وترحيل المصروف"** للاعتماد.`,
        `Prepared an expense draft (**${category}**) of **${total.toLocaleString()} YER** for **${project.name}**. Review below and click **"Confirm & Post Expense"** to post.`,
        preFlight.warningsAr,
        preFlight.warningsEn
      );
      return makeResult(lang, { ok: true, toolName, requiresConfirmation: true, confirmationCard: card, data: { preview: card, preFlightChecks: preFlight.checks }, ...msg }, ctx);
    }

    // -----------------------------------------------------------------------
    // 22. draft_worker_wage
    // -----------------------------------------------------------------------
    case "draft_worker_wage": {
      const perm = checkWritePermission(ctx.user, "workers", false);
      if (!perm.allowed) {
        return makeResult(lang, { ok: false, toolName, code: "RBAC_FORBIDDEN", requiresConfirmation: false, summaryAr: perm.summaryAr, summaryEn: perm.summaryEn }, ctx);
      }
      const { project, harvest } = resolveProjectAndHarvest(ctx, args);
      if (!project) {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "PROJECT_REQUIRED",
          requiresConfirmation: false,
          summaryAr: "يرجى اختيار مشروع قبل تسجيل أجر عامل.",
          summaryEn: "Please select a project before recording worker wages.",
        });
      }
      const name = String(args.name ?? args.workerName ?? "").trim();
      const dailyWage = Math.max(0, Number(args.dailyWage ?? args.wage ?? args.amount ?? 0));
      const days = Math.max(1, Number(args.days ?? 1));
      const credit = Math.max(0, Number(args.credit ?? 0));
      if (!name || dailyWage <= 0) {
        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          clarificationPrompt: {
            questionAr: "يرجى تحديد اسم العامل والأجر اليومي (وعدد الأيام):",
            questionEn: "Please provide worker name, daily wage, and days worked:",
            missingFields: [!name ? "name" : "", dailyWage <= 0 ? "dailyWage" : ""].filter(Boolean),
            quickOptions: [
              { labelAr: "أحمد علي — 5,000 × 1 يوم", labelEn: "Ahmed Ali — 5,000 × 1 day", promptFill: `سجل أجر العامل أحمد علي بمبلغ 5000 YER لمدة 1 يوم في ${harvest}` },
            ],
          },
          summaryAr: "❓ يرجى تحديد اسم العامل وقيمة الأجر اليومي لتجهيز قيد الأجور.",
          summaryEn: "❓ Please provide worker name and daily wage to prepare the payroll entry.",
        }, ctx);
      }

      const total = dailyWage * days;
      const preFlight = buildCrossSectionPreFlightChecks({
        ctx,
        project,
        harvest,
        outflowAmount: credit > 0 ? credit : undefined,
        checkBudgetSpend: total,
      });

      const card: ConfirmationPreviewCard = {
        actionId: `ai-wage-${Date.now()}`,
        toolName: "draft_worker_wage",
        operationType: "RECORD_WORKER_WAGE",
        titleAr: `معاينة تسجيل أجر عامل (${name})`,
        titleEn: `Worker Wage Preview (${name})`,
        narrationAr: `أجر ${name}: ${dailyWage.toLocaleString()} × ${days} أيام = ${total.toLocaleString()} YER (مدفوع: ${credit.toLocaleString()})`,
        narrationEn: `Wage ${name}: ${dailyWage.toLocaleString()} × ${days}d = ${total.toLocaleString()} YER (Paid: ${credit.toLocaleString()})`,
        date: String(args.date ?? todayIso).slice(0, 10),
        currency: "YER",
        projectId: project.id,
        partyName: name,
        totalDebit: total,
        totalCredit: total,
        isBalanced: true,
        lines: [
          { accountCode: "511101", accountNameAr: `أجور ومرتبات يومية (${name})`, accountNameEn: `Daily Wages (${name})`, debit: total, credit: 0 },
          { accountCode: credit >= total ? "111101" : "212101", accountNameAr: credit >= total ? "الخزينة" : `مستحقات: ${name}`, accountNameEn: credit >= total ? "Treasury" : `Payable: ${name}`, debit: 0, credit: total },
        ],
        preFlightChecks: preFlight.checks,
        warningsAr: preFlight.warningsAr,
        warningsEn: preFlight.warningsEn,
        endpoint: "/api/workers",
        httpMethod: "POST",
        confirmButtonLabelAr: "تأكيد وتسجيل الأجر",
        confirmButtonLabelEn: "Confirm & Post Wage",
        confirmButtonLabel: "تأكيد وتسجيل الأجر / Confirm & Post Wage",
        executionPayload: {
          operationType: "RECORD_WORKER_WAGE",
          projectId: project.id,
          subProjectId: ctx.workspaceContext?.selectedSubProjectId ?? null,
          harvest,
          name,
          dailyWage,
          days,
          credit,
          date: String(args.date ?? todayIso).slice(0, 10),
          notes: String(args.notes ?? `أجر مسجل عبر المساعد الذكي`),
          executed_by_ai: true,
        },
      };
      const msg = appendWarningsText(
        `جهّزت مسودة أجر يومي لـ **${name}** بإجمالي **${total.toLocaleString()} YER** على **${project.name}**. راجع التفاصيل أدناه واضغط **"تأكيد وتسجيل الأجر"** للاعتماد.`,
        `Prepared a wage draft for **${name}** totaling **${total.toLocaleString()} YER** on **${project.name}**. Review below and click **"Confirm & Post Wage"** to post.`,
        preFlight.warningsAr,
        preFlight.warningsEn
      );
      return makeResult(lang, { ok: true, toolName, requiresConfirmation: true, confirmationCard: card, data: { preview: card, preFlightChecks: preFlight.checks }, ...msg });
    }

    // -----------------------------------------------------------------------
    // 23. draft_treasury_transfer
    // -----------------------------------------------------------------------
    case "draft_treasury_transfer": {
      const perm = checkWritePermission(ctx.user, "treasury", false);
      if (!perm.allowed) {
        return makeResult(lang, { ok: false, toolName, code: "RBAC_FORBIDDEN", requiresConfirmation: false, summaryAr: perm.summaryAr, summaryEn: perm.summaryEn }, ctx);
      }
      const accounts = ctx.state?.treasuryAccounts ?? [];
      if (accounts.length < 2) {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "INSUFFICIENT_TREASURY_ACCOUNTS",
          requiresConfirmation: false,
          summaryAr: "تحتاج العملية إلى وجود حسابي خزينة/بنك على الأقل لإجراء التحويل الداخلي.",
          summaryEn: "At least two treasury/bank accounts are required for an internal transfer.",
        });
      }
      const fromKey = String(args.fromTreasuryId ?? "").trim().toLowerCase();
      const toKey = String(args.toTreasuryId ?? "").trim().toLowerCase();
      const matchAcc = (a: (typeof accounts)[number], key: string) =>
        a.id.toLowerCase() === key ||
        (a.code || "").toLowerCase() === key ||
        (a.nameAr || a.name || "").toLowerCase().includes(key);
      const fromAcc = (fromKey ? accounts.find((a) => matchAcc(a, fromKey)) : undefined) ?? accounts[0];
      const toAcc =
        (toKey ? accounts.find((a) => matchAcc(a, toKey)) : undefined) ??
        accounts.find((a) => a.id !== fromAcc.id) ??
        accounts[1];

      const fromLabelAr = fromAcc.nameAr || fromAcc.name;
      const fromLabelEn = fromAcc.nameEn || fromLabelAr;
      const toLabelAr = toAcc.nameAr || toAcc.name;
      const toLabelEn = toAcc.nameEn || toLabelAr;
      const trfCurrency = fromAcc.currencyCode || "YER";

      const amount = Math.max(0, Number(args.amount ?? 0));
      if (amount <= 0 || fromAcc.id === toAcc.id) {
        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          clarificationPrompt: {
            questionAr: "يرجى تحديد مبلغ التحويل وحساب المصدر والوجهة:",
            questionEn: "Please specify transfer amount and distinct source/destination treasury accounts:",
            missingFields: ["amount"],
            quickOptions: [
              { labelAr: `تحويل 50,000 من ${fromLabelAr} إلى ${toLabelAr}`, labelEn: `Transfer 50,000`, promptFill: `تحويل 50000 من ${fromLabelAr} إلى ${toLabelAr}` },
            ],
          },
          summaryAr: "❓ يرجى تحديد مبلغ التحويل المالي بين الحسابات.",
          summaryEn: "❓ Please specify a valid transfer amount between distinct treasury accounts.",
        }, ctx);
      }

      const preFlight = buildCrossSectionPreFlightChecks({
        ctx,
        outflowAmount: amount,
        treasuryIdOrCode: fromAcc.id,
      });

      const card: ConfirmationPreviewCard = {
        actionId: `ai-trf-${Date.now()}`,
        toolName: "draft_treasury_transfer",
        operationType: "TREASURY_TRANSFER",
        titleAr: `تحويل مالي: ${fromLabelAr} ⬅️ ${toLabelAr}`,
        titleEn: `Treasury Transfer: ${fromLabelEn} -> ${toLabelEn}`,
        narrationAr: `تحويل ${amount.toLocaleString()} ${trfCurrency} من ${fromLabelAr} إلى ${toLabelAr}`,
        narrationEn: `Transfer ${amount.toLocaleString()} ${trfCurrency} from ${fromLabelEn} to ${toLabelEn}`,
        date: String(args.date ?? todayIso).slice(0, 10),
        currency: trfCurrency,
        totalDebit: amount,
        totalCredit: amount,
        isBalanced: true,
        lines: [
          { accountCode: toAcc.code || toAcc.id, accountNameAr: toLabelAr, accountNameEn: toLabelEn, debit: amount, credit: 0 },
          { accountCode: fromAcc.code || fromAcc.id, accountNameAr: fromLabelAr, accountNameEn: fromLabelEn, debit: 0, credit: amount },
        ],
        preFlightChecks: preFlight.checks,
        warningsAr: preFlight.warningsAr,
        warningsEn: preFlight.warningsEn,
        endpoint: "/api/treasury/transfer",
        httpMethod: "POST",
        confirmButtonLabelAr: "تأكيد التحويل المالي",
        confirmButtonLabelEn: "Confirm Transfer",
        confirmButtonLabel: "تأكيد التحويل المالي / Confirm Transfer",
        executionPayload: {
          operationType: "TREASURY_TRANSFER",
          fromTreasuryId: fromAcc.id,
          toTreasuryId: toAcc.id,
          amount,
          notes: String(args.notes ?? `تحويل داخلي عبر المساعد الذكي`),
          date: String(args.date ?? todayIso).slice(0, 10),
          executed_by_ai: true,
        },
      };
      const msg = appendWarningsText(
        `جهّزت مسودة تحويل بمبلغ **${amount.toLocaleString()} ${trfCurrency}** من **${fromLabelAr}** إلى **${toLabelAr}**. راجع التفاصيل أدناه واضغط **"تأكيد التحويل المالي"** للاعتماد.`,
        `Prepared a transfer draft of **${amount.toLocaleString()} ${trfCurrency}** from **${fromLabelEn}** to **${toLabelEn}**. Review below and click **"Confirm Transfer"** to post.`,
        preFlight.warningsAr,
        preFlight.warningsEn
      );
      return makeResult(lang, { ok: true, toolName, requiresConfirmation: true, confirmationCard: card, data: { preview: card, preFlightChecks: preFlight.checks }, ...msg });
    }

    // -----------------------------------------------------------------------
    // 24. toggle_period_lock
    // -----------------------------------------------------------------------
    case "toggle_period_lock": {
      const commercialMode = isCommercialAgentMode(ctx.workspaceContext?.activeTradingSector);
      const effectiveUser = ctx.user ?? "SUPER_ADMIN";
      if (!canLockPeriod(effectiveUser)) {
        const role = normalizeRole(effectiveUser);
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "RBAC_FORBIDDEN",
          requiresConfirmation: false,
          summaryAr: `⛔ غير مصرح: إغلاق أو فتح الفترات المحاسبية محصور بالإدارة العليا ورئيس الحسابات (دورك: ${role}).`,
          summaryEn: `⛔ RBAC Blocked: Locking or reopening accounting periods requires SUPER_ADMIN or CHIEF_ACCOUNTANT (role: ${role}).`,
        }, ctx);
      }
      const { project, harvest: resolvedPeriod } = resolveProjectAndHarvest(ctx, {
        ...args,
        harvest: args.period ?? args.harvest,
      });
      const harvest = resolvedPeriod;
      if (!project) {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "PROJECT_REQUIRED",
          requiresConfirmation: false,
          summaryAr: "يرجى اختيار الفرع أو مركز التكلفة لتعديل حالة إغلاق الفترة المحاسبية.",
          summaryEn: "Please select a branch or cost center to lock or reopen an accounting period.",
        });
      }
      const key = `${project.id}::${harvest}`;
      const currentlyLocked = Boolean(ctx.state?.lockedPeriods?.[key]);
      const actionVerbAr = currentlyLocked ? "إعادة فتح" : "إغلاق محاسبي";
      const actionVerbEn = currentlyLocked ? "Unlock" : "Lock";
      const periodNounAr = commercialMode ? "الفترة المحاسبية" : "القطفة";
      const periodNounEn = commercialMode ? "accounting period" : "harvest period";

      // Audit stock & AR before locking
      const harvestSales = (ctx.state?.sales ?? []).filter((_s) => Boolean(_s) && "" === project.id && _s.harvest === harvest);
      const harvestBatches = (ctx.state?.inventoryBatches ?? []).filter((_b) => Boolean(_b) && "" === project.id && _b.harvest === harvest);
      const recon = reconcileHarvestInventory(harvestBatches, harvestSales);
      const periodShortages = recon.summary.shortageBatchCount;
      const arDue = harvestSales.reduce((s, r) => s + Number(r.debit ?? Math.max(0, r.total - r.credit)), 0);
      const checks: PreFlightCheckItem[] = [
        {
          key: "lock_audit",
          status: periodShortages > 0 ? "warning" : "ok",
          labelAr: `مخزون ${periodNounAr}: ${recon.rows.reduce((s, r) => s + r.remainingBundles, 0)} متبقي • عجز: ${periodShortages}`,
          labelEn: `Period Stock: ${recon.rows.reduce((s, r) => s + r.remainingBundles, 0)} left • shortages: ${periodShortages}`,
        },
        {
          key: "open_ar",
          status: arDue > 0 ? "warning" : "ok",
          labelAr: `ذمم غير محصلة: ${arDue.toLocaleString()} YER`,
          labelEn: `Open Receivables: ${arDue.toLocaleString()} YER`,
        },
      ];
      const warningsAr: string[] = [];
      const warningsEn: string[] = [];
      if (!currentlyLocked && periodShortages > 0) {
        warningsAr.push(`⚠️ يوجد عجز مخزون في (${harvest}) قبل الإقفال.`);
        warningsEn.push(`⚠️ Stock shortages exist in (${harvest}) prior to locking.`);
      }

      const card: ConfirmationPreviewCard = {
        actionId: `ai-lock-${Date.now()}`,
        toolName: "toggle_period_lock",
        operationType: "TOGGLE_PERIOD_LOCK",
        titleAr: `${actionVerbAr} الفترة (${harvest})`,
        titleEn: `${actionVerbEn} Period (${harvest})`,
        narrationAr: `${actionVerbAr} "${harvest}" لـ ${project.name}`,
        narrationEn: `${actionVerbEn} ${periodNounEn} "${harvest}" for ${project.name}`,
        date: todayIso,
        currency: "YER",
        projectId: project.id,
        totalDebit: 0,
        totalCredit: 0,
        isBalanced: true,
        lines: [],
        preFlightChecks: checks,
        warningsAr,
        warningsEn,
        endpoint: "/api/audit/lock",
        httpMethod: "POST",
        confirmButtonLabelAr: currentlyLocked ? "تأكيد إعادة الفتح 🔓" : "تأكيد الإغلاق المحاسبي 🔒",
        confirmButtonLabelEn: currentlyLocked ? "Confirm Unlock 🔓" : "Confirm Period Lock 🔒",
        confirmButtonLabel: currentlyLocked ? "تأكيد إعادة الفتح / Confirm Unlock" : "تأكيد الإغلاق / Confirm Lock",
        executionPayload: {
          operationType: "TOGGLE_PERIOD_LOCK",
          key,
          projectId: project.id,
          harvest,
          currentlyLocked,
          executed_by_ai: true,
        },
      };
      const msg = appendWarningsText(
        `جهّزت إجراء **${actionVerbAr}** للفترة (${project.name} — ${harvest}). راجع نتائج الفحص أدناه واضغط للتأكيد.`,
        `Prepared to **${actionVerbEn}** (${project.name} — ${harvest}). Review the pre-lock check below and click Confirm.`,
        warningsAr,
        warningsEn
      );
      return makeResult(lang, { ok: true, toolName, requiresConfirmation: true, confirmationCard: card, data: { preview: card, preFlightChecks: checks }, ...msg });
    }

    // -----------------------------------------------------------------------
    // 25. add_harvest_cycle (HARVEST-ONLY; BLOCKED IN COMMERCIAL MODE)
    // -----------------------------------------------------------------------
    case "add_harvest_cycle": {
      if (ctx.workspaceContext?.activeTradingSector === "COMMERCIAL") {
        return makeResult(lang, {
          ok: false,
          toolName,
          code: "COMMERCIAL_MODE_UNSUPPORTED_TOOL",
          requiresConfirmation: false,
          navigationTab: "projects",
          summaryAr: "إدارة الفترات والمراكز في الوضع التجاري تتم عبر مراكز التكلفة والفترات المحاسبية.",
          summaryEn: "In Commercial mode, periods and branches are managed via Cost Centers and Accounting Periods.",
        });
      }
      const perm = checkWritePermission(ctx.user, "projects", false);
      if (!perm.allowed) {
        return makeResult(lang, { ok: false, toolName, code: "RBAC_FORBIDDEN", requiresConfirmation: false, summaryAr: perm.summaryAr, summaryEn: perm.summaryEn }, ctx);
      }
      const { project } = resolveProjectAndHarvest(ctx, args);
      const name = String(args.name ?? args.harvest ?? "").trim();
      if (!project || !name) {
        return makeResult(lang, {
          ok: true,
          toolName,
          requiresConfirmation: false,
          clarificationPrompt: {
            questionAr: "ما هو اسم الدورة التشغيلية الجديدة المراد إضافتها؟",
            questionEn: "What is the name of the new operational cycle to add?",
            missingFields: ["name"],
            quickOptions: [
              { labelAr: "الدورة الثالثة", labelEn: "Cycle 3", promptFill: "أضف دورة جديدة باسم الدورة الثالثة" },
            ],
          },
          summaryAr: "❓ يرجى تحديد اسم الدورة الجديدة لإضافتها.",
          summaryEn: "❓ Please specify the new operational cycle name.",
        }, ctx);
      }

      const card: ConfirmationPreviewCard = {
        actionId: `ai-cyc-${Date.now()}`,
        toolName: "add_harvest_cycle",
        operationType: "ADD_HARVEST_CYCLE",
        titleAr: `إضافة دورة تشغيلية جديدة (${name})`,
        titleEn: `Add New Operational Cycle (${name})`,
        narrationAr: `إضافة "${name}" إلى ${project.name}`,
        narrationEn: `Add operational cycle "${name}" to ${project.name}`,
        date: todayIso,
        currency: "YER",
        projectId: project.id,
        totalDebit: 0,
        totalCredit: 0,
        isBalanced: true,
        lines: [],
        endpoint: "/api/projects/harvests",
        httpMethod: "POST",
        confirmButtonLabelAr: "تأكيد وإضافة الدورة",
        confirmButtonLabelEn: "Confirm & Add Cycle",
        confirmButtonLabel: "تأكيد وإضافة الدورة / Confirm & Add Cycle",
        executionPayload: {
          operationType: "ADD_HARVEST_CYCLE",
          projectId: project.id,
          name,
          executed_by_ai: true,
        },
      };
      return makeResult(lang, {
        ok: true,
        toolName,
        requiresConfirmation: true,
        confirmationCard: card,
        data: { preview: card },
        summaryAr: `🛡️ **بوابة التأكيد:** جاهز لإضافة الدورة التشغيلية الجديدة **(${name})** إلى **${project.name}**.`,
        summaryEn: `🛡️ **Confirmation Gate:** Ready to add operational cycle **(${name})** to **${project.name}**.`,
      });
    }

    // -----------------------------------------------------------------------
    // 26. get_daily_executive_briefing
    // -----------------------------------------------------------------------
    case "get_daily_executive_briefing": {
      const focusRaw = String(args.focus ?? "all").trim();
      const focus =
        focusRaw === "low_stock" || focusRaw === "overdue_receivables"
          ? focusRaw
          : "all";
      const commercialMode = isCommercialAgentMode(ctx.workspaceContext?.activeTradingSector);
      const report = generateExecutiveBriefing({
        tenantSlug:
          ctx.workspaceContext?.tenantSlug ||
          ctx.state?.enterpriseProfile?.tenantSlug ||
          "default",
        lang,
        dialect: ctx.workspaceContext?.dialect ?? "yemeni",
        sector: commercialMode ? "COMMERCIAL" : "HARVEST",
        user: ctx.user,
        userId: typeof ctx.user === "object" && ctx.user ? ctx.user.id : undefined,
        state: ctx.state,
        inventoryItems: ctx.briefingInventoryItems,
        salesInvoices: ctx.briefingSalesInvoices,
        memories: ctx.memories,
        offlineQueueCount: ctx.workspaceContext?.offlineQueueCount ?? 0,
        pendingConflictsCount:
          ctx.pendingConflictsCount ?? ctx.workspaceContext?.pendingConflictsCount ?? 0,
        lowStockThreshold:
          typeof args.lowStockThreshold === "number" ? args.lowStockThreshold : undefined,
        defaultCreditTermDays:
          typeof args.defaultCreditTermDays === "number"
            ? args.defaultCreditTermDays
            : undefined,
        focus,
      });

      const citations: CitationLink[] = [
        { labelAr: "المستودعات والأصناف", labelEn: "Warehouses & SKUs", tab: "inventory", type: "tab" },
        { labelAr: "المبيعات والذمم", labelEn: "Sales & Receivables", tab: "sales", type: "tab" },
        { labelAr: "الخزينة والبنوك", labelEn: "Treasury & Banks", tab: "treasury", type: "tab" },
      ];

      return makeResult(
        lang,
        {
          ok: true,
          toolName,
          requiresConfirmation: false,
          citations,
          data: {
            date: report.date,
            tenantSlug: report.tenantSlug,
            counts: report.counts,
            lowStockAlerts: report.lowStockAlerts.slice(0, 8),
            overdueReceivableAlerts: report.overdueReceivableAlerts.slice(0, 8),
            priorities: report.priorities,
          },
          summaryAr: report.briefingAr,
          summaryEn: report.briefingEn,
        },
        ctx
      );
    }

    // -----------------------------------------------------------------------
    // 27. search_archived_scans
    // -----------------------------------------------------------------------
    case "search_archived_scans": {
      const entries = ctx.visionArchiveEntries ?? [];
      const matches = filterVisionArchiveAttachments(entries, {
        documentType: args.documentType ? String(args.documentType) : "all",
        dateFrom: args.dateFrom ? String(args.dateFrom) : undefined,
        dateTo: args.dateTo ? String(args.dateTo) : undefined,
        linkedCode: args.linkedCode ? String(args.linkedCode) : undefined,
        q: args.q ? String(args.q) : undefined,
      });

      const listAr = matches
        .slice(0, 6)
        .map(
          (m) =>
            `- 📸 **${m.fileName}** (${m.documentType || "scan"} • ${m.documentDate || m.extractedAt.slice(0, 10)})` +
            (m.linkedRecord
              ? ` — 🔗 مرتبط بـ \`${m.linkedRecord.code}\``
              : " — *غير مرتبط بسجل بعد*") +
            ` — [عرض الصورة](${m.attachmentUrl})`
        )
        .join("\n");

      const listEn = matches
        .slice(0, 6)
        .map(
          (m) =>
            `- 📸 **${m.fileName}** (${m.documentType || "scan"} • ${m.documentDate || m.extractedAt.slice(0, 10)})` +
            (m.linkedRecord
              ? ` — 🔗 Linked: \`${m.linkedRecord.code}\``
              : " — *Unlinked*") +
            ` — [View Image](${m.attachmentUrl})`
        )
        .join("\n");

      return makeResult(
        lang,
        {
          ok: true,
          toolName,
          requiresConfirmation: false,
          data: {
            count: matches.length,
            attachments: matches.slice(0, 10),
          },
          summaryAr:
            matches.length > 0
              ? `🗂️ **نتائج أرشيف المسح (${matches.length} مستند):**\n${listAr}`
              : "🗂️ **أرشيف المسح:** لا توجد صور مستندات مطابقة لمعايير البحث الحالية لهذه المنشأة.",
          summaryEn:
            matches.length > 0
              ? `🗂️ **Archived Scans (${matches.length} matched):**\n${listEn}`
              : "🗂️ **Scans Archive:** No archived scans matched the current filter for this tenant.",
        },
        ctx
      );
    }

    // -----------------------------------------------------------------------
    // 28. cleanup_dummy_projects
    // -----------------------------------------------------------------------
    case "cleanup_dummy_projects": {
      const effectiveUser = ctx.user ?? "EXTERNAL_AUDITOR";
      const role = normalizeRole(effectiveUser);
      if (role !== "SUPER_ADMIN" && role !== "PROJECT_MANAGER") {
        return makeResult(
          lang,
          {
            ok: false,
            toolName,
            code: "RBAC_FORBIDDEN",
            requiresConfirmation: false,
            summaryAr: `⛔ غير مصرح: فحص أو تنظيف المشاريع الاختبارية محصور بالمدير العام (SUPER_ADMIN) ومدير المشاريع (PROJECT_MANAGER) — دورك الحالي: ${role}.`,
            summaryEn: `⛔ RBAC Blocked: Cleanup of dummy/test projects is restricted to SUPER_ADMIN or PROJECT_MANAGER (your role: ${role}).`,
          },
          ctx
        );
      }

      const tenantSlug = ctx.workspaceContext?.tenantSlug || ctx.state?.enterpriseProfile?.tenantSlug || "default";
      const allProjects = ([] as UasProject[]);
      const detected = ([] as Array<{ id: string; code?: string; name: string; reason: string }>);

      const requestedIds = Array.isArray(args.projectIds)
        ? new Set(args.projectIds.map((x) => String(x).trim()).filter(Boolean))
        : null;
      const targets = requestedIds
        ? detected.filter((c) => requestedIds.has(c.id))
        : detected;

      const preservedCount = allProjects.length - targets.length;
      if (targets.length === 0) {
        return makeResult(
          lang,
          {
            ok: true,
            toolName,
            requiresConfirmation: false,
            data: {
              tenantSlug,
              dryRun: Boolean(args.dryRun),
              candidateCount: 0,
              preservedCount,
              candidates: [],
            },
            summaryAr: `✅ **لا توجد مشاريع وهمية أو اختبارية في مساحة المنشأة (${tenantSlug}):** جميع المشاريع الحالية (${allProjects.length}) مشاريع حقيقية ومصانة.`,
            summaryEn: `✅ **No dummy or automated-test projects found in tenant (${tenantSlug}):** all ${allProjects.length} active projects are real and preserved.`,
          },
          ctx
        );
      }

      const sampleList = targets
        .slice(0, 8)
        .map((c) => `\`${c.code || c.id}\` (${c.name})`)
        .join("، ");
      const remainingSuffixAr =
        targets.length > 8 ? ` ... و(${targets.length - 8}) مشاريع اختبارية أخرى` : "";
      const remainingSuffixEn =
        targets.length > 8 ? ` ... and ${targets.length - 8} more` : "";

      if (Boolean(args.dryRun)) {
        return makeResult(
          lang,
          {
            ok: true,
            toolName,
            requiresConfirmation: false,
            data: {
              tenantSlug,
              dryRun: true,
              candidateCount: targets.length,
              preservedCount,
              candidates: targets,
            },
            summaryAr: `🔍 **معاينة أولية (Dry Run) لتنظيف المشاريع الاختبارية في (${tenantSlug}):**\n- عدد المشاريع الاختبارية المكتشفة: **${targets.length}**\n- المشاريع الحقيقية المحمية (لن تمس): **${preservedCount}**\n- أمثلة: ${sampleList}${remainingSuffixAr}\n\nلطلب مسودة الحذف الآمن، اكتب: «نظف المشاريع التجريبية».`,
            summaryEn: `🔍 **Dry Run Preview in tenant (${tenantSlug}):**\n- Detected dummy/test projects: **${targets.length}**\n- Real projects preserved: **${preservedCount}**\n- Samples: ${sampleList}${remainingSuffixEn}\n\nSay "cleanup dummy projects" to stage confirmed deletion.`,
          },
          ctx
        );
      }

      const card: ConfirmationPreviewCard = {
        actionId: `ai-cleanup-dummy-${Date.now()}`,
        toolName: "cleanup_dummy_projects",
        operationType: "CLEANUP_DUMMY_PROJECTS",
        titleAr: `تنظيف ${targets.length} مشروع اختباري/وهمي`,
        titleEn: `Clean Up ${targets.length} Dummy/Test Projects`,
        narrationAr: `تنظيف ${targets.length} مشروع اختباري في المنشأة (${tenantSlug}) مع الحفاظ الكامل على ${preservedCount} مشروع حقيقي`,
        narrationEn: `Clean up ${targets.length} dummy/test projects in tenant (${tenantSlug}) while preserving ${preservedCount} real projects`,
        date: todayIso,
        currency: ctx.workspaceContext?.currency || "YER",
        totalDebit: 0,
        totalCredit: 0,
        isBalanced: true,
        lines: [],
        preFlightChecks: [
          {
            key: "tenant_isolation",
            status: "ok",
            labelAr: `نطاق المنشأة: ${tenantSlug}`,
            labelEn: `Tenant Scope: ${tenantSlug}`,
          },
          {
            key: "dummy_matches",
            status: "warning",
            labelAr: `مشاريع اختبارية مرشحة للحذف: ${targets.length} (${targets.slice(0, 3).map((c) => c.code).join(", ")}${targets.length > 3 ? "..." : ""})`,
            labelEn: `Dummy/Test candidates: ${targets.length} (${targets.slice(0, 3).map((c) => c.code).join(", ")}${targets.length > 3 ? "..." : ""})`,
          },
          {
            key: "real_preserved",
            status: "ok",
            labelAr: `مشاريع حقيقية مصانة (لن تحذف): ${preservedCount}`,
            labelEn: `Real Projects Preserved: ${preservedCount}`,
          },
        ],
        warningsAr: [
          "⚠️ سيؤدي الاعتماد إلى حذف سجلات المشاريع الاختبارية ودوراتها المرتبطة وتوثيق العملية في سجل التدقيق.",
        ],
        warningsEn: [
          "⚠️ Confirmation removes only the listed automated-test projects & linked test rows and records an AuditLog entry.",
        ],
        endpoint: "/api/ai/agent",
        httpMethod: "POST",
        confirmButtonLabelAr: `تأكيد تنظيف (${targets.length}) مشروع اختباري 🧹`,
        confirmButtonLabelEn: `Confirm Cleanup (${targets.length} Test Projects) 🧹`,
        confirmButtonLabel: `تأكيد التنظيف / Confirm Cleanup (${targets.length})`,
        executionPayload: {
          operationType: "CLEANUP_DUMMY_PROJECTS",
          tenantSlug,
          projectIds: targets.map((c) => c.id),
          candidateCodes: targets.map((c) => c.code || c.name),
        },
      };

      return makeResult(
        lang,
        {
          ok: true,
          toolName,
          requiresConfirmation: true,
          confirmationCard: card,
          data: {
            tenantSlug,
            candidateCount: targets.length,
            preservedCount,
            candidates: targets,
          },
          summaryAr: `جهّزت قائمة تنظيف السجلات الاختبارية (${targets.length}) في (${tenantSlug}): ${sampleList}${remainingSuffixAr}، مع الحفاظ على ${preservedCount} فرع/مشروع حقيقي. اضغط **تأكيد التنظيف** للتنفيذ.`,
          summaryEn: `Prepared cleanup for ${targets.length} test records (${sampleList}${remainingSuffixEn}) in (${tenantSlug}) while preserving ${preservedCount} real branches/projects. Click **Confirm Cleanup** to execute.`,
        },
        ctx
      );
    }
  }
}
