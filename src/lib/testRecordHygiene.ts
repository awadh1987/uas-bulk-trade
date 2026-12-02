/**
 * Shared helpers to detect, badge, and toggle synthetic / automated-test / smoke records
 * (such as `IDEM_*`, `FY87906`, `SMOKE-*`, `SKU-BSY-*` artifacts) so live tenant workspaces
 * stay clean during daily accounting and demonstrations.
 */

const SYNTHETIC_TOKEN_RE =
  /(?:^|[\s\-_(/])(?:IDEM_[A-Za-z0-9_-]{3,}|FY8\d{4,}|SMOKE[-_][A-Za-z0-9_-]+|FIXTURE[-_][A-Za-z0-9_-]+|DUMMY[-_][A-Za-z0-9_-]+|SKU-BSY-\d{4,}|TSK-?\d{5,})(?:$|[\s\-_)/])/i;

const SYNTHETIC_NAME_RE =
  /(?:^|\s)(?:Smoke\s*Test|Dummy\s*Project|Test\s*Fixture|صنف\s+بمحركات(?:\s|$)|اختبار\s+وهمي|مشروع\s+تجريبي\s+للاختبار)/i;

const SYNTHETIC_EXACT_PREFIX_RE = /^(?:IDEM_|__TEST__|TEST_SMOKE|MOCK_)/i;

export function isSyntheticTestText(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (SYNTHETIC_EXACT_PREFIX_RE.test(trimmed)) return true;
  if (SYNTHETIC_TOKEN_RE.test(trimmed)) return true;
  if (SYNTHETIC_NAME_RE.test(trimmed)) return true;
  return false;
}

const CANDIDATE_KEYS = [
  "id",
  "code",
  "sku",
  "voucherNo",
  "sequenceNumber",
  "invoiceNumber",
  "poNumber",
  "billNumber",
  "paymentNumber",
  "receiptNumber",
  "entryNumber",
  "reference",
  "referenceId",
  "batch",
  "batchCode",
  "harvest",
  "name",
  "nameAr",
  "nameEn",
  "customer",
  "customerName",
  "vendorName",
  "workerName",
  "description",
  "notes",
  "grade",
  "gradeLabel",
  "requestNumber",
  "draftNumber",
  "fullName",
  "recipientName",
  "titleAr",
  "phone",
] as const;

export function isSyntheticTestRecord(record: unknown): boolean {
  if (!record || typeof record !== "object") return false;
  const obj = record as Record<string, unknown>;

  for (const key of CANDIDATE_KEYS) {
    if (isSyntheticTestText(obj[key])) {
      return true;
    }
  }

  // Also check nested vendor/customer/client/item summaries when attached
  const nestedClientAccount = obj.clientAccount as Record<string, unknown> | undefined;
  if (nestedClientAccount && isSyntheticTestRecord(nestedClientAccount)) return true;

  const nestedCustomer = obj.customerObj as Record<string, unknown> | undefined;
  if (nestedCustomer && isSyntheticTestRecord(nestedCustomer)) return true;

  const nestedVendor = obj.vendor as Record<string, unknown> | undefined;
  if (nestedVendor && (isSyntheticTestText(nestedVendor.nameAr) || isSyntheticTestText(nestedVendor.code))) {
    return true;
  }

  const nestedWorker = obj.worker as Record<string, unknown> | undefined;
  if (nestedWorker && (isSyntheticTestText(nestedWorker.nameAr) || isSyntheticTestText(nestedWorker.code))) {
    return true;
  }

  return false;
}

export function filterOutSyntheticTestRecords<T>(
  items: readonly T[],
  hideTestRecords: boolean
): { visible: T[]; hiddenCount: number } {
  if (!hideTestRecords) {
    let hiddenCount = 0;
    for (const item of items) {
      if (isSyntheticTestRecord(item)) hiddenCount += 1;
    }
    return { visible: [...items], hiddenCount };
  }

  const visible: T[] = [];
  let hiddenCount = 0;
  for (const item of items) {
    if (isSyntheticTestRecord(item)) {
      hiddenCount += 1;
    } else {
      visible.push(item);
    }
  }
  return { visible, hiddenCount };
}

const SYNTHETIC_PUBLIC_TENANT_SLUG_RE =
  /^(phase\d+[-_]|p[1-6][-_]|sync[-_]gov[-_]|dynamic[-_]reg[-_]|devgov[-_]|bkp[-_]|mon[-_]test|brandtest[-_]|autologin[-_]|align[-_]|alwaha[-_]|tenant[-_](alpha|beta|gamma)|other[-_]\d+)/i;
const SYNTHETIC_PUBLIC_TENANT_NAME_RE =
  /(اختبار|تجريبي|بدون ترخيص|لتجارة القات|\btest\b|\bunlicensed\b|\bplaceholder\b|\bsynthetic\b)/i;

export function isSyntheticPublicTenant(tenant: {
  tenantId?: string | null;
  slug?: string | null;
  companyName?: string | null;
  nameAr?: string | null;
  nameEn?: string | null;
}): boolean {
  if (process.env.UAS_SHOW_TEST_TENANTS === "1") return false;
  const slug = String(tenant.slug || "").trim();
  const tenantId = String(tenant.tenantId || "").trim();
  if (
    SYNTHETIC_PUBLIC_TENANT_SLUG_RE.test(slug) ||
    SYNTHETIC_PUBLIC_TENANT_SLUG_RE.test(tenantId) ||
    /[-_]test([-_]|$)/i.test(slug) ||
    /[-_]test([-_]|$)/i.test(tenantId) ||
    /[-_]\d{4,}$/.test(slug) ||
    /[-_]\d{4,}$/.test(tenantId)
  ) {
    return true;
  }
  const names = [tenant.companyName, tenant.nameAr, tenant.nameEn];
  if (names.some((n) => typeof n === "string" && SYNTHETIC_PUBLIC_TENANT_NAME_RE.test(n))) {
    return true;
  }
  return isSyntheticTestRecord(tenant);
}
