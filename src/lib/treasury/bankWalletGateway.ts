import crypto from "node:crypto";
import { isSqliteRuntime } from "@/lib/sqliteBootstrap";
import { safeOutboundFetch } from "@/lib/security/ssrfGuard";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { prisma } from "@/lib/prisma";
import { parseAccountingSettings } from "@/lib/accountingSettings";
import {
  ensureControlAccountTx,
  getExchangeRateToYER,
  postJournalEntry,
} from "@/lib/accounting/ledgerService";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import { dAdd, dDiv, dMul, dSub } from "@/lib/decimalMath";
import { assertDateNotInClosedFiscalYear } from "@/lib/fiscalYearClosingEngine";
import type {
  BankPayoutPayload,
  BankPayoutResult,
  GatewayProvider,
  UasBankPaymentDispatch,
} from "@/types/uas";
import * as XLSX from "xlsx";
import { resolveExportSignature, type ExportActorMeta } from "@/lib/uiFormatters";

// ---------------------------------------------------------------------------
// Provider Constants & Sandbox Simulation Identifiers
// ---------------------------------------------------------------------------
export const SUPPORTED_GATEWAY_PROVIDERS: GatewayProvider[] = [
  "MANUAL",
  "KURAIMI_API",
  "JAWALI_API",
  "JEEB_API",
  "ONECASH_API",
  "FLOOSAK_API",
  "CUSTOM_WEBHOOK",
];

export const PROVIDER_LABELS: Record<GatewayProvider, { ar: string; en: string; prefix: string }> = {
  MANUAL: { ar: "يدوي / تحويل بنكي تقليدي", en: "Manual Bank Transfer", prefix: "MAN" },
  KURAIMI_API: { ar: "بنك الكريمي (Kuraimi Express)", en: "Kuraimi Express API", prefix: "KRM" },
  JAWALI_API: { ar: "محفظة جوالي (Jawali / WeCash)", en: "Jawali Wallet API", prefix: "JWL" },
  JEEB_API: { ar: "محفظة جيب (Jeeb / CAC Bank)", en: "Jeeb Wallet API", prefix: "JEB" },
  ONECASH_API: { ar: "محفظة ون كاش (OneCash)", en: "OneCash Wallet API", prefix: "ONE" },
  FLOOSAK_API: { ar: "محفظة فلوسك (Floosak)", en: "Floosak Wallet API", prefix: "FLS" },
  CUSTOM_WEBHOOK: { ar: "رابط مخصص (Custom Webhook API)", en: "Custom Webhook API", prefix: "CST" },
};

export interface InboundWebhookInput {
  provider: string;
  payload: {
    eventId?: string;
    referenceId?: string;
    customerPhone?: string;
    customerCode?: string;
    invoiceNumber?: string;
    amount: number;
    currency?: string;
    treasuryAccountId?: string;
    notes?: string;
  };
  rawBody?: string;
  signatureHeader?: string | null;
  requireSignature?: boolean;
}

export function computeWebhookSignature(
  payload: Record<string, unknown> | string,
  secret: string
): string {
  const bodyStr = typeof payload === "string" ? payload : JSON.stringify(payload);
  return crypto.createHmac("sha256", secret).update(bodyStr, "utf8").digest("hex");
}

export function verifyWebhookSignature(
  payload: Record<string, unknown> | string,
  signatureHeader: string | null | undefined,
  secret: string
): boolean {
  if (!signatureHeader || !secret) return false;
  const cleaned = signatureHeader
    .trim()
    .replace(/^sha256=/i, "")
    .replace(/^hmac-sha256=/i, "")
    .trim()
    .toLowerCase();
  if (!cleaned) return false;
  try {
    const expectedHex = computeWebhookSignature(payload, secret).toLowerCase();
    const gotBuf = Buffer.from(cleaned, "utf8");
    const expectedBuf = Buffer.from(expectedHex, "utf8");
    if (gotBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(gotBuf, expectedBuf);
  } catch {
    return false;
  }
}

function decryptCredentialsPayload(enc: string): string {
  const trimmed = enc.trim();
  const isEncryptedFormat =
    trimmed.startsWith("enc:v1:") || trimmed.startsWith("tdb1$");
  if (!isEncryptedFormat) return trimmed;

  const rawKey = (
    process.env.UAS_GATEWAY_CREDENTIALS_KEY ||
    process.env.UAS_CUSTOM_DB_KEY ||
    process.env.UAS_CREDENTIALS_KEY ||
    ""
  ).trim();
  if (!rawKey) {
    throw new Error("GATEWAY_CREDENTIALS_KEY_MISSING: Encrypted gateway credentials require decryption key.");
  }
  const key = crypto.createHash("sha256").update(rawKey, "utf8").digest();

  if (trimmed.startsWith("enc:v1:")) {
    const parts = trimmed.split(":");
    if (parts.length !== 5) throw new Error("GATEWAY_CREDENTIALS_CORRUPT: Invalid enc:v1 format.");
    const iv = Buffer.from(parts[2], "base64url");
    const tag = Buffer.from(parts[3], "base64url");
    const ct = Buffer.from(parts[4], "base64url");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  }

  // tdb1$<iv>$<tag>$<ct>
  const parts = trimmed.split("$");
  if (parts.length !== 4) throw new Error("GATEWAY_CREDENTIALS_CORRUPT: Invalid tdb1 format.");
  const iv = Buffer.from(parts[1], "base64url");
  const tag = Buffer.from(parts[2], "base64url");
  const ct = Buffer.from(parts[3], "base64url");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
}

function resolveSecretFromCredentialsEnc(enc: string | null | undefined): string | null {
  if (!enc || !enc.trim()) return null;
  let plain: string;
  try {
    plain = decryptCredentialsPayload(enc);
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(plain) as Record<string, unknown>;
    const candidate = parsed.webhookSecret || parsed.hmacSecret || parsed.secret;
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  } catch {
    // Plain secret fallback
  }
  return plain.trim() || null;
}

function resolveApiTokenFromCredentialsEnc(enc: string | null | undefined): string | null {
  if (!enc || !enc.trim()) return null;
  const plain = decryptCredentialsPayload(enc);
  try {
    const parsed = JSON.parse(plain) as Record<string, unknown>;
    const candidate = parsed.apiToken || parsed.bearerToken || parsed.token || parsed.apiKey;
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    return null;
  } catch {
    return plain.trim() || null;
  }
}

export interface StatementRowInput {
  date: string;
  referenceId?: string;
  description?: string;
  debit?: number;
  credit?: number;
  balance?: number;
}

export interface StatementReconcileResult {
  treasuryAccountId: string;
  statementTotalRows: number;
  matchedCount: number;
  matchedTotal: number;
  unmatchedInUasCount: number;
  unmatchedUasCount: number;
  unmatchedUasTotal: number;
  unmatchedInBankCount: number;
  unmatchedBankCount: number;
  unmatchedBankTotal: number;
  totalStatementCredit: number;
  totalStatementDebit: number;
  totalMatchedAmount: number;
  matchedRows: Array<{
    statementRow: StatementRowInput;
    dispatchId?: string;
    dispatchNumber?: string;
    journalEntryId?: string;
    entryNumber?: string;
    externalReferenceId?: string;
    matchedBy: "externalReferenceId" | "amount_and_date" | "exact_match";
  }>;
  unmatchedInUas: StatementRowInput[];
  unmatchedInBank: Array<{
    dispatchId: string;
    dispatchNumber: string;
    amount: number;
    beneficiaryName: string;
    externalReferenceId?: string | null;
    createdAt: string;
  }>;
  details: Array<{
    date: string;
    referenceId?: string;
    description?: string;
    amount: number;
    status: "MATCHED" | "UNMATCHED_IN_SYSTEM" | "UNMATCHED_IN_BANK";
  }>;
}

async function resolveExistingUserId(
  tx: Pick<typeof prisma, "user">,
  candidateUserId?: string,
  candidateUserName?: string
): Promise<string> {
  if (candidateUserId) {
    const exists = await tx.user.findUnique({ where: { id: candidateUserId } });
    if (exists) return exists.id;
    try {
      const created = await tx.user.create({
        data: {
          id: candidateUserId,
          username: candidateUserId,
          name: candidateUserName || "Treasury Operator",
          fullName: candidateUserName || "Treasury Operator",
          email: `${candidateUserId}@uas.local`,
          passwordHash: "NOPASSWORD",
          role: "SUPER_ADMIN",
        },
      });
      return created.id;
    } catch {
      const fallback = await tx.user.findFirst({ select: { id: true } });
      if (fallback) return fallback.id;
    }
  }
  const firstUser = await tx.user.findFirst({ select: { id: true } });
  if (firstUser) return firstUser.id;
  const created = await tx.user.create({
    data: {
      username: "system_treasury",
      name: "System Treasury",
      fullName: "System Treasury",
      email: "treasury@uas.local",
      passwordHash: "NOPASSWORD",
      role: "SUPER_ADMIN",
    },
  });
  return created.id;
}

/**
 * Executes a single Bank or E-Wallet payout against a configured TreasuryAccount.
 * Supports Approval & Fiscal Year period locks, Daily Limits & Balances,
 * Transfer Fee calculations, Sandbox Simulation, and Atomic GL Posting.
 */
export async function executeBankOrWalletPayout(
  payload: BankPayoutPayload
): Promise<BankPayoutResult> {
  const {
    treasuryAccountId,
    sourceVoucherType,
    sourceVoucherId,
    beneficiaryName,
    beneficiaryAccountOrPhone,
    amount,
    currencyCode = "YER",
    exchangeRate: explicitExchangeRate,
    costCenterId = null,
    idempotencyKey,
    actor = { userId: "system", userName: "System / Admin" },
  } = payload;

  if (!treasuryAccountId) throw new Error("TREASURY_ACCOUNT_ID_REQUIRED");
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("INVALID_PAYOUT_AMOUNT: Amount must be positive");
  if (!beneficiaryName?.trim()) throw new Error("BENEFICIARY_NAME_REQUIRED");
  if (!beneficiaryAccountOrPhone?.trim()) throw new Error("BENEFICIARY_ACCOUNT_OR_PHONE_REQUIRED");
  if (!idempotencyKey?.trim()) throw new Error("IDEMPOTENCY_KEY_REQUIRED");

  // 1. Idempotency Check: Return existing record if already dispatched (or report prior failure)
  const existing = await prisma.bankPaymentDispatch.findUnique({
    where: { idempotencyKey: idempotencyKey.trim() },
  });
  if (existing) {
    if (existing.status === "FAILED") {
      throw new Error(`GATEWAY_DISPATCH_FAILED: فشل تنفيذ التحويل مسبقاً (${existing.dispatchNumber})`);
    }
    return {
      ok: true,
      dispatch: existing as unknown as UasBankPaymentDispatch,
      feeAmount: Number(existing.feeAmount),
      totalDebited: dAdd(existing.amount, existing.feeAmount, 4),
      externalReferenceId: existing.externalReferenceId,
      journalEntryId: existing.journalEntryId,
      messageAr: `تم استرجاع العملية مسبقاً (${existing.dispatchNumber}) - محصنة ضد التكرار.`,
      messageEn: `Idempotent execution: already dispatched (${existing.dispatchNumber}).`,
    };
  }

  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);
  const curUpper = (currencyCode || "YER").toUpperCase();

  // Phase 1 DB Tx: Validate Period Lock, FX, Daily Limit, Treasury Balance & Reserve Dispatch Row
  const prep = await prisma.$transaction(async (tx) => {
    await assertDateNotInClosedFiscalYear(tx, now);
    await assertCommercialPostingDateOpenTx(tx, now);

    // 3. Treasury Account Verification & Daily Limit Guard
    const treasury = await tx.treasuryAccount.findUnique({
      where: { id: treasuryAccountId },
      include: { account: true },
    });
    if (!treasury) throw new Error("TREASURY_ACCOUNT_NOT_FOUND");
    if (!treasury.isActive) throw new Error("TREASURY_ACCOUNT_INACTIVE");

    // Reset daily used amount if date changed
    let dailyUsed = Number(treasury.dailyUsedAmount) || 0;
    if (treasury.lastDailyResetDate !== todayStr) {
      dailyUsed = 0;
    }

    const rate =
      curUpper === "YER"
        ? 1
        : explicitExchangeRate !== undefined && Number.isFinite(Number(explicitExchangeRate)) && Number(explicitExchangeRate) > 0
          ? Number(explicitExchangeRate)
          : await getExchangeRateToYER(tx, curUpper, now);

    // Fee computation
    const feePercent = Number(treasury.transferFeePercent) || 0;
    const feeAmount = feePercent > 0 ? dDiv(dMul(amount, feePercent, 4), 100, 4) : 0;
    const totalDebited = dAdd(amount, feeAmount, 4);
    const baseAmount = dMul(amount, rate, 4);
    const baseTotalDebited = dMul(totalDebited, rate, 4);

    // FX conversion to treasury currency
    const trCur = (treasury.currencyCode || treasury.currency || "YER").toUpperCase();
    const trRate = trCur === "YER" ? 1 : await getExchangeRateToYER(tx, trCur, now);
    const amountInTreasuryCur = dDiv(baseAmount, trRate, 4);
    const totalDebitedInTreasuryCur = dDiv(baseTotalDebited, trRate, 4);
    const feeInTreasuryCur = dDiv(dMul(feeAmount, rate, 4), trRate, 4);

    // Serialize concurrent payout reservations on PostgreSQL using row-level lock
    if (!isSqliteRuntime()) {
      await tx.$queryRawUnsafe(
        `SELECT id FROM "TreasuryAccount" WHERE id = $1 FOR UPDATE`,
        treasuryAccountId
      );
    }

    const dailyLimit = Number(treasury.dailyLimit) || 0;
    const queuedRows = await tx.bankPaymentDispatch.findMany({
      where: {
        treasuryAccountId,
        status: "QUEUED",
      },
      select: { amount: true, feeAmount: true, baseAmount: true },
    });
    const inFlightBase = queuedRows.reduce(
      (sum, row) => dAdd(sum, Number(row.baseAmount || 0), 4),
      0
    );
    const inFlightInTrCur = trRate > 0 ? dDiv(inFlightBase, trRate, 4) : inFlightBase;

    if (dailyLimit > 0 && dAdd(dAdd(dailyUsed, inFlightInTrCur, 4), amountInTreasuryCur, 4) > dailyLimit) {
      throw new Error(
        `DAILY_LIMIT_EXCEEDED: تجاوز مبلغ التحويل (${amount.toLocaleString()} ${curUpper}) الحد اليومي المسموح به (${dailyLimit.toLocaleString()} ${trCur}).`
      );
    }

    // Resolve target account and check existing PV GL status
    const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
    const controlAccounts = parseAccountingSettings(settingsRow).controlAccounts;

    let pvRow: { id: string; journalEntryId: string | null; vendor?: { accountId: string | null } | null } | null = null;
    let billRow: { id: string; status: string; currency: string; exchangeRate: unknown; totalAmount: unknown; paidAmount: unknown; vendor?: { accountId: string | null } | null } | null = null;
    let wageRow: { id: string; totalWage: unknown; creditAmount: unknown; worker?: { accountId: string | null } | null } | null = null;
    let pvAlreadyPosted = false;
    let targetDebitAccountId: string | undefined;

    if (sourceVoucherType === "WORKER_WAGE") {
      wageRow = await tx.workerWageEntry.findUnique({
        where: { id: sourceVoucherId },
        include: { worker: { select: { accountId: true } } },
      });
      if (wageRow?.worker?.accountId) {
        targetDebitAccountId = wageRow.worker.accountId;
      } else {
        const workerAccount = await tx.account.findFirst({
          where: { code: { startsWith: "212190" }, isPostable: true },
        });
        targetDebitAccountId = workerAccount?.id;
      }
    } else if (sourceVoucherType === "VENDOR_BILL") {
      billRow = await tx.vendorBill.findFirst({
        where: { OR: [{ id: sourceVoucherId }, { billNumber: sourceVoucherId }] },
        include: { vendor: { select: { accountId: true } } },
      });
      if (billRow?.vendor?.accountId) {
        targetDebitAccountId = billRow.vendor.accountId;
      }
    } else if (sourceVoucherType === "PAYMENT_VOUCHER") {
      pvRow = await tx.paymentVoucher.findFirst({
        where: { OR: [{ id: sourceVoucherId }, { voucherNumber: sourceVoucherId }] },
        include: { vendor: { select: { accountId: true } } },
      });
      if (pvRow?.journalEntryId) {
        const existingPvJe = await tx.journalEntry.findUnique({
          where: { id: pvRow.journalEntryId },
          select: { id: true, status: true, isReversed: true },
        });
        if (existingPvJe && !existingPvJe.isReversed && existingPvJe.status === "POSTED") {
          pvAlreadyPosted = true;
        }
      }
      if (pvRow?.vendor?.accountId) {
        targetDebitAccountId = pvRow.vendor.accountId;
      } else {
        const vendorAccount = await tx.account.findFirst({
          where: { code: { startsWith: "211190" }, isPostable: true },
        });
        targetDebitAccountId = vendorAccount?.id;
      }
    }

    if (!targetDebitAccountId) {
      const fallbackCode =
        sourceVoucherType === "WORKER_WAGE"
          ? "212101"
          : sourceVoucherType === "VENDOR_BILL" || sourceVoucherType === "PAYMENT_VOUCHER"
            ? controlAccounts.apAccount || "211101"
            : controlAccounts.operatingExpenseAccount || "524101";
      const fallbackAcc = await ensureControlAccountTx(tx, fallbackCode, {
        nameAr:
          sourceVoucherType === "WORKER_WAGE"
            ? "رواتب وأجور مستحقة"
            : sourceVoucherType === "VENDOR_BILL" || sourceVoucherType === "PAYMENT_VOUCHER"
              ? "ذمم الموردين"
              : "مصاريف تشغيلية",
        nameEn:
          sourceVoucherType === "WORKER_WAGE"
            ? "Wages Payable"
            : sourceVoucherType === "VENDOR_BILL" || sourceVoucherType === "PAYMENT_VOUCHER"
              ? "Accounts Payable"
              : "Operating Expenses",
        type: sourceVoucherType === "VENDOR_BILL" || sourceVoucherType === "PAYMENT_VOUCHER" || sourceVoucherType === "WORKER_WAGE" ? "LIABILITY" : "EXPENSE",
        parentCode:
          sourceVoucherType === "WORKER_WAGE"
            ? "212100"
            : sourceVoucherType === "VENDOR_BILL" || sourceVoucherType === "PAYMENT_VOUCHER"
              ? "211100"
              : "524100",
      });
      targetDebitAccountId = fallbackAcc.id;
    }

    const requiredBalanceCheck = dAdd(
      pvAlreadyPosted ? feeInTreasuryCur : totalDebitedInTreasuryCur,
      inFlightInTrCur,
      4
    );
    const currentBalance = Number(treasury.balance) || 0;
    if (currentBalance < requiredBalanceCheck) {
      throw new Error(
        `INSUFFICIENT_TREASURY_BALANCE: رصيد الخزينة/المحفظة الحالي (${currentBalance.toLocaleString()} ${trCur}) غير كافٍ لتغطية التحويل والرسوم (${requiredBalanceCheck.toLocaleString()}).`
      );
    }

    const provider = (treasury.gatewayProvider || "MANUAL") as GatewayProvider;
    const dispatchNumber = `DSP-${now.getUTCFullYear()}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const validUserId = await resolveExistingUserId(tx, actor.userId, actor.userName);

    const queuedDispatch = await tx.bankPaymentDispatch.create({
      data: {
        dispatchNumber,
        treasuryAccountId,
        sourceVoucherType,
        sourceVoucherId,
        beneficiaryName,
        beneficiaryAccountOrPhone,
        amount,
        feeAmount,
        currencyCode: curUpper,
        exchangeRate: rate,
        baseAmount,
        provider,
        externalReferenceId: null,
        status: "QUEUED",
        rawResponseJson: JSON.stringify({ phase: "QUEUED" }),
        idempotencyKey: idempotencyKey.trim(),
        costCenterId,
        journalEntryId: null,
        executedById: validUserId,
        executedByName: actor.userName,
        executedAt: null,
      },
    });

              return {
                dispatchId: queuedDispatch.id,
                dispatchNumber,
                validUserId,
                treasury,
                provider,
                rate,
                feeAmount,
                totalDebited,
                baseAmount,
                baseTotalDebited,
                amountInTreasuryCur,
                totalDebitedInTreasuryCur,
                feeInTreasuryCur,
                dailyUsed,
                controlAccounts,
                targetDebitAccountId,
                pvAlreadyPosted,
                pvRowId: pvRow?.id ?? null,
                pvExistingJeId: pvRow?.journalEntryId ?? null,
                billRowId: billRow?.id ?? null,
                wageRowId: wageRow?.id ?? null,
              };
            });

            // Phase 2: External Gateway HTTP Call OUTSIDE any DB Transaction
            const providerMeta = PROVIDER_LABELS[prep.provider] || PROVIDER_LABELS.MANUAL;
            let externalReferenceId: string;
            let execStatus: "EXECUTED" | "PENDING_OTP" | "FAILED" = "EXECUTED";
            let rawResponseJson = "";

            if (prep.treasury.isSandbox) {
              const randSuffix = Math.floor(1000 + Math.random() * 9000);
              const timeSlice = Date.now().toString().slice(-6);
              externalReferenceId = `${providerMeta.prefix}-SBX-${timeSlice}-${randSuffix}`;
              execStatus = "EXECUTED";
              rawResponseJson = JSON.stringify({
                mode: "SANDBOX_SIMULATOR",
                provider: prep.provider,
                externalReferenceId,
                merchantId: prep.treasury.gatewayMerchantId || "SBX_MERCHANT_DEFAULT",
                beneficiary: beneficiaryName,
                accountOrPhone: beneficiaryAccountOrPhone,
                amount,
                feeAmount: prep.feeAmount,
                currency: curUpper,
                executedAt: new Date().toISOString(),
              });
            } else if (prep.provider === "MANUAL") {
              const timeSlice = Date.now().toString().slice(-6);
              externalReferenceId = `MAN-${timeSlice}-${Math.floor(1000 + Math.random() * 9000)}`;
              execStatus = "EXECUTED";
              rawResponseJson = JSON.stringify({ mode: "MANUAL", externalReferenceId });
            } else if (prep.treasury.gatewayEndpointUrl) {
              try {
                const apiHeaders: Record<string, string> = {
                  "Content-Type": "application/json",
                  "X-Merchant-Id": prep.treasury.gatewayMerchantId || "",
                };
                if (prep.treasury.gatewayCredentialsEnc) {
                  const bearer = resolveApiTokenFromCredentialsEnc(prep.treasury.gatewayCredentialsEnc);
                  if (!bearer) {
                    throw new Error("GATEWAY_CREDENTIALS_DECRYPT_FAILED: Unable to resolve API bearer token.");
                  }
                  apiHeaders["Authorization"] = `Bearer ${bearer}`;
                }

                const res = await safeOutboundFetch(prep.treasury.gatewayEndpointUrl, {
                  method: "POST",
                  headers: apiHeaders,
                  allowHttp: false,
                  allowLocalInTest: true,
                  timeoutMs: 10_000,
                  circuitKey: `bank-gateway:${prep.provider}`,
                  body: JSON.stringify({
                    action: "PAYOUT",
                    provider: prep.provider,
                    sourceVoucherType,
                    sourceVoucherId,
                    beneficiaryName,
                    beneficiaryAccountOrPhone,
                    amount,
                    currencyCode: curUpper,
                    idempotencyKey: idempotencyKey.trim(),
                  }),
                });
                const data = await res.json().catch(() => ({}));
                externalReferenceId = data.referenceId || data.transactionId || `${providerMeta.prefix}-LIVE-${Date.now()}`;
                execStatus = res.ok ? "EXECUTED" : "FAILED";
                rawResponseJson = JSON.stringify(data);
              } catch (apiErr: unknown) {
                externalReferenceId = `${providerMeta.prefix}-ERR-${Date.now()}`;
                execStatus = "FAILED";
                const errMsg = apiErr instanceof Error ? apiErr.message : "Gateway API timeout";
                rawResponseJson = JSON.stringify({ error: errMsg });
              }
            } else {
              // Fail closed: never simulate EXECUTED live payouts when endpoint URL is blank
              externalReferenceId = `${providerMeta.prefix}-NOCFG-${Date.now()}`;
              execStatus = "FAILED";
              rawResponseJson = JSON.stringify({
                error: "GATEWAY_ENDPOINT_NOT_CONFIGURED: Live bank payout endpoint URL is required.",
              });
            }

            // Phase 3 DB Tx: Persist FAILED or Complete EXECUTED Accounting & Subledger Updates
            if (execStatus === "FAILED") {
              await prisma.$transaction(async (tx) => {
                await tx.bankPaymentDispatch.update({
                  where: { id: prep.dispatchId },
                  data: {
                    status: "FAILED",
                    externalReferenceId,
                    rawResponseJson,
                  },
                });
                await appendAuditLogTx(tx, {
                  userId: actor.userId,
                  userDisplay: actor.userName,
                  userRole: "TREASURY_OFFICER",
                  actionType: "DISPATCH_FAILED",
                  entityReference: `BankPaymentDispatch:${prep.dispatchId}`,
                  details: JSON.stringify({
                    dispatchNumber: prep.dispatchNumber,
                    provider: prep.provider,
                    amount,
                    currencyCode: curUpper,
                    externalReferenceId,
                    error: rawResponseJson,
                  }),
                });
              });
              throw new Error(`GATEWAY_DISPATCH_FAILED: فشل تنفيذ التحويل عبر ${providerMeta.ar}: ${rawResponseJson}`);
            }

            return await prisma.$transaction(async (tx) => {
              const feeAccountCode = prep.controlAccounts.bankFeeAccount || "531201";
              const feeExpenseAccount = await ensureControlAccountTx(tx, feeAccountCode, {
                nameAr: "عمولات ومصاريف بنكية",
                nameEn: "Bank Charges & Fees",
                type: "EXPENSE",
                parentCode: "531200",
              });

              let postedJournalEntryId: string | null = prep.pvExistingJeId;
              let balanceDecInTrCur = 0;
              let baseDecYER = 0;

              if (prep.pvAlreadyPosted) {
                if (prep.feeAmount > 0.0001) {
                  const feeJe = await postJournalEntry({
                    tx,
                    date: now,
                    costCenterId,
                    reference: `${externalReferenceId}-FEE`,
                    narrationAr: `عمولة تحويل بنكي (${providerMeta.ar}) - سند ${sourceVoucherId}`,
                    narrationEn: `Bank Transfer Fee (${providerMeta.en}) - Voucher ${sourceVoucherId}`,
                    sourceType: "BANK_GATEWAY_PAYOUT",
                    sourceId: prep.dispatchId,
                    createdById: prep.validUserId,
                    status: "POSTED",
                    skipApprovalCheck: true,
                    lines: [
                      {
                        accountId: feeExpenseAccount.id,
                        debit: prep.feeAmount,
                        currency: curUpper,
                        exchangeRate: prep.rate,
                        costCenterId,
                        memo: `عمولة تحويل بنكي (${providerMeta.ar}) - ${beneficiaryName}`,
                      },
                      {
                        accountId: prep.treasury.accountId,
                        credit: prep.feeAmount,
                        currency: curUpper,
                        exchangeRate: prep.rate,
                        costCenterId,
                        memo: `خصم عمولة تحويل بنكي (${providerMeta.ar}) - مرجع: ${externalReferenceId}`,
                      },
                    ],
                  });
                  postedJournalEntryId = feeJe.id;
                  balanceDecInTrCur = prep.feeInTreasuryCur;
                  baseDecYER = dMul(prep.feeAmount, prep.rate, 4);
                }
              } else {
                const jeLines = [
                  {
                    accountId: prep.treasury.accountId,
                    credit: prep.totalDebited,
                    currency: curUpper,
                    exchangeRate: prep.rate,
                    costCenterId,
                    memo: `صرف بنكي/محفظة (${providerMeta.ar}) للمستفيد: ${beneficiaryName} - مرجع: ${externalReferenceId}`,
                  },
                  {
                    accountId: prep.targetDebitAccountId,
                    debit: amount,
                    currency: curUpper,
                    exchangeRate: prep.rate,
                    costCenterId,
                    memo: `حوالة مصرفية (${providerMeta.ar}) إلى ${beneficiaryName} (${beneficiaryAccountOrPhone})`,
                  },
                  ...(prep.feeAmount > 0
                    ? [
                      {
                        accountId: feeExpenseAccount.id,
                        debit: prep.feeAmount,
                        currency: curUpper,
                        exchangeRate: prep.rate,
                        costCenterId,
                        memo: `عمولة تحويل بنكي (${providerMeta.ar}) - ${beneficiaryName}`,
                      },
                    ]
                    : []),
                ];

                const journalEntry = await postJournalEntry({
                  tx,
                  date: now,
                  costCenterId,
                  reference: externalReferenceId,
                  narrationAr: `تحويل بنكي آلي (${providerMeta.ar}) - سند ${sourceVoucherType} #${sourceVoucherId}`,
                  narrationEn: `Automated Bank Transfer (${providerMeta.en}) - Voucher ${sourceVoucherType} #${sourceVoucherId}`,
                  sourceType: "BANK_GATEWAY_PAYOUT",
                  sourceId: sourceVoucherId,
                  createdById: prep.validUserId,
                  status: "POSTED",
                  skipApprovalCheck: true,
                  lines: jeLines,
                });
                postedJournalEntryId = journalEntry.id;
                balanceDecInTrCur = prep.totalDebitedInTreasuryCur;
                baseDecYER = prep.baseTotalDebited;

                if (prep.pvRowId && !prep.pvExistingJeId) {
                  await tx.paymentVoucher.update({
                    where: { id: prep.pvRowId },
                    data: { journalEntryId: journalEntry.id },
                  });
                }
              }

              if (sourceVoucherType === "VENDOR_BILL" && prep.billRowId) {
                const bill = await tx.vendorBill.findUnique({ where: { id: prep.billRowId } });
                if (bill && bill.status !== "VOIDED") {
                  const billCur = (bill.currency || "YER").toUpperCase();
                  const billRate =
                    billCur === "YER"
                      ? 1
                      : Number(bill.exchangeRate) > 0
                        ? Number(bill.exchangeRate)
                        : await getExchangeRateToYER(tx, billCur, now);
                  const appliedInBillCur = dDiv(prep.baseAmount, billRate, 4);
                  const nextPaid = dAdd(bill.paidAmount, appliedInBillCur, 4);
                  const nextDue = Math.max(0, dSub(bill.totalAmount, nextPaid, 4));
                  await tx.vendorBill.update({
                    where: { id: bill.id },
                    data: {
                      paidAmount: nextPaid,
                      balanceDue: nextDue,
                      status: nextDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
                    },
                  });
                }
              } else if (sourceVoucherType === "WORKER_WAGE" && prep.wageRowId) {
                const wage = await tx.workerWageEntry.findUnique({ where: { id: prep.wageRowId } });
                if (wage && wage.documentStatus !== "VOIDED") {
                  const nextCredit = dAdd(wage.creditAmount, prep.baseAmount, 4);
                  const nextDebitBal = Math.max(0, dSub(wage.totalWage, nextCredit, 4));
                  await tx.workerWageEntry.update({
                    where: { id: wage.id },
                    data: {
                      creditAmount: nextCredit,
                      debitBalance: nextDebitBal,
                    },
                  });
                }
              }

              const dispatch = await tx.bankPaymentDispatch.update({
                where: { id: prep.dispatchId },
                data: {
                  externalReferenceId,
                  status: execStatus,
                  rawResponseJson,
                  journalEntryId: postedJournalEntryId,
                  executedAt: new Date(),
                },
              });

              // 8. Update Treasury Account Balances & Daily Counter (row-locked on PostgreSQL)
              if (!isSqliteRuntime()) {
                await tx.$queryRawUnsafe(
                  `SELECT id FROM "TreasuryAccount" WHERE id = $1 FOR UPDATE`,
                  treasuryAccountId
                );
              }
              const freshTreasury = await tx.treasuryAccount.findUniqueOrThrow({ where: { id: treasuryAccountId } });
              await tx.treasuryAccount.update({
                where: { id: treasuryAccountId },
                data: {
                  balance: dSub(freshTreasury.balance, balanceDecInTrCur, 4),
                  balanceYER: dSub(freshTreasury.balanceYER, baseDecYER, 4),
                  dailyUsedAmount: dAdd(prep.dailyUsed, prep.amountInTreasuryCur, 4),
                  lastDailyResetDate: todayStr,
                },
              });

              // 9. Write Immutable Audit Log Entry with real SHA-256 chain hash
              await appendAuditLogTx(tx, {
                userId: actor.userId,
                userDisplay: actor.userName,
                userRole: "TREASURY_OFFICER",
                actionType: "DISPATCH_EXECUTED",
                entityReference: `BankPaymentDispatch:${dispatch.id}`,
                details: JSON.stringify({
                  dispatchNumber: prep.dispatchNumber,
                  provider: prep.provider,
                  amount,
                  feeAmount: prep.feeAmount,
                  currencyCode: curUpper,
                  externalReferenceId,
                  beneficiary: beneficiaryName,
                  journalEntryId: postedJournalEntryId,
                }),
              });

              return {
                ok: true,
                dispatch: dispatch as unknown as UasBankPaymentDispatch,
                feeAmount: prep.feeAmount,
                totalDebited: prep.totalDebited,
                externalReferenceId,
                journalEntryId: postedJournalEntryId,
                messageAr: `تم تنفيذ التحويل البنكي بنجاح (${externalReferenceId}) عبر ${providerMeta.ar}.`,
                messageEn: `Bank payout successfully dispatched (${externalReferenceId}) via ${providerMeta.en}.`,
              };
            });
          }

          /**
           * Handles inbound collection webhooks from payment gateways and digital wallets.
           * Automatically matches customer invoices and reconciles without duplicate postings.
           */
          export async function processInboundCollectionWebhook(
            input: InboundWebhookInput
          ): Promise<{ ok: boolean; duplicate?: boolean; dispatchId?: string; message: string }> {
            const { provider, payload } = input;

            if (input.requireSignature || input.signatureHeader) {
              const targetTreasury = payload.treasuryAccountId
                ? await prisma.treasuryAccount.findUnique({
                  where: { id: payload.treasuryAccountId },
                  select: { gatewayCredentialsEnc: true },
                })
                : await prisma.treasuryAccount.findFirst({
                  where: { gatewayProvider: provider, isActive: true },
                  select: { gatewayCredentialsEnc: true },
                });
              const secret =
                resolveSecretFromCredentialsEnc(targetTreasury?.gatewayCredentialsEnc) ||
                (process.env.UAS_WEBHOOK_SECRET || "").trim();
              if (!secret) {
                throw new Error(
                  "WEBHOOK_SECRET_NOT_CONFIGURED: UAS_WEBHOOK_SECRET or treasury gateway secret must be configured"
                );
              }
              const verified =
                (input.rawBody && verifyWebhookSignature(input.rawBody, input.signatureHeader, secret)) ||
                verifyWebhookSignature(payload as Record<string, unknown>, input.signatureHeader, secret);
              if (!verified) {
                throw new Error("INVALID_WEBHOOK_SIGNATURE: Webhook HMAC signature verification failed");
              }
            }

            const amountNum = Number(payload.amount);
            if (!Number.isFinite(amountNum) || amountNum <= 0) {
              throw new Error("INVALID_COLLECTION_AMOUNT: Inbound collection amount must be positive");
            }

            const eventId = payload.eventId || payload.referenceId;
            const fallbackHash = crypto
              .createHash("sha256")
              .update(JSON.stringify({ provider, payload }))
              .digest("hex")
              .slice(0, 24);
            const idempotencyKey = `WH-${provider}-${eventId || fallbackHash}`;

            // Check duplicate webhook delivery
            const existingDispatch = await prisma.bankPaymentDispatch.findUnique({
              where: { idempotencyKey },
            });
            if (existingDispatch) {
              return {
                ok: true,
                duplicate: true,
                dispatchId: existingDispatch.id,
                message: `Webhook event already processed and reconciled (${existingDispatch.dispatchNumber}).`,
              };
            }

            const now = new Date();
            return await prisma.$transaction(async (tx) => {
              await assertDateNotInClosedFiscalYear(tx, now);
              await assertCommercialPostingDateOpenTx(tx, now);

              // Locate or fallback Treasury Account
              let treasury = payload.treasuryAccountId
                ? await tx.treasuryAccount.findUnique({ where: { id: payload.treasuryAccountId } })
                : null;

              if (!treasury) {
                treasury = await tx.treasuryAccount.findFirst({
                  where: { gatewayProvider: provider, isActive: true },
                });
              }
              if (!treasury) {
                treasury = await tx.treasuryAccount.findFirst({
                  where: { isActive: true },
                });
              }
              if (!treasury) {
                throw new Error("NO_ACTIVE_TREASURY_ACCOUNT_FOR_COLLECTION");
              }

              const dispatchNumber = `DSP-${now.getUTCFullYear()}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

              const amount = amountNum;
              const currencyCode = (payload.currency || treasury.currencyCode || "YER").toUpperCase();
              const fxRate = currencyCode === "YER" ? 1 : await getExchangeRateToYER(tx, currencyCode, now);
              const baseAmount = dMul(amount, fxRate, 4);

              // Match SalesInvoice / Customer if supplied, otherwise post to Customer Advances (213101)
              const matchedInvoice = payload.invoiceNumber
                ? await tx.salesInvoice.findFirst({
                  where: { invoiceNumber: payload.invoiceNumber, status: { not: "VOIDED" } },
                  include: { customer: true },
                })
                : null;
              let matchedCustomer = matchedInvoice?.customer ?? null;
              if (!matchedCustomer && (payload.customerCode || payload.customerPhone)) {
                matchedCustomer = await tx.customer.findFirst({
                  where: {
                    OR: [
                      ...(payload.customerCode ? [{ code: payload.customerCode }] : []),
                      ...(payload.customerPhone ? [{ phone: payload.customerPhone }] : []),
                    ],
                  },
                });
              }

              const creditAccountSpec = matchedCustomer?.accountId
                ? { accountId: matchedCustomer.accountId }
                : { accountCode: "213101" };
              const validUserId = await resolveExistingUserId(tx, "system", `Gateway Webhook (${provider})`);

              const collectionJe = await postJournalEntry({
                tx,
                date: now,
                costCenterId: matchedInvoice?.costCenterId ?? matchedCustomer?.costCenterId ?? null,
                reference: payload.referenceId || eventId || dispatchNumber,
                narrationAr: `تحصيل إلكتروني وارد (${provider}) - ${matchedCustomer?.nameAr || payload.customerPhone || dispatchNumber}`,
                narrationEn: `Inbound Collection Webhook (${provider}) - ${payload.referenceId || dispatchNumber}`,
                sourceType: "BANK_GATEWAY_COLLECTION",
                sourceId: matchedInvoice?.id ?? matchedCustomer?.id ?? dispatchNumber,
                projectId: matchedInvoice?.projectId ?? null,
                createdById: validUserId,
                status: "POSTED",
                skipApprovalCheck: true,
                lines: [
                  {
                    accountId: treasury.accountId,
                    debit: amount,
                    currency: currencyCode,
                    exchangeRate: fxRate,
                    memo: `توريد تحصيل إلكتروني إلى ${treasury.nameAr}`,
                  },
                  {
                    ...creditAccountSpec,
                    credit: amount,
                    currency: currencyCode,
                    exchangeRate: fxRate,
                    memo: matchedCustomer
                      ? `تحصيل من العميل ${matchedCustomer.nameAr}`
                      : `دفعة إلكترونية معلقة تحت الحساب (${provider})`,
                  },
                ],
              });

              let amountInInvCurr = 0;
              if (matchedInvoice) {
                const invCur = (matchedInvoice.currency || "YER").toUpperCase();
                const invRate =
                  invCur === "YER"
                    ? 1
                    : Number(matchedInvoice.exchangeRate) > 0
                      ? Number(matchedInvoice.exchangeRate)
                      : await getExchangeRateToYER(tx, invCur, matchedInvoice.date);
                amountInInvCurr = dDiv(baseAmount, invRate, 4);
                const nextPaid = dAdd(matchedInvoice.paidAmount, amountInInvCurr, 4);
                const nextDue = Math.max(0, dSub(matchedInvoice.totalAmount, nextPaid, 4));
                await tx.salesInvoice.update({
                  where: { id: matchedInvoice.id },
                  data: {
                    paidAmount: nextPaid,
                    balanceDue: nextDue,
                    status: nextDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
                  },
                });
              }

              if (matchedCustomer) {
                const voucherNo = `RV-WH-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
                await tx.receiptVoucher.create({
                  data: {
                    voucherNumber: voucherNo,
                    referenceNumber: payload.referenceId || eventId || dispatchNumber,
                    date: now,
                    customerId: matchedCustomer.id,
                    invoiceId: matchedInvoice?.id ?? null,
                    allocationsJson: matchedInvoice
                      ? JSON.stringify([{ invoiceId: matchedInvoice.id, amount: amountInInvCurr }])
                      : null,
                    unappliedAmount: matchedInvoice ? 0 : amount,
                    treasuryId: treasury.id,
                    costCenterId: matchedInvoice?.costCenterId ?? matchedCustomer.costCenterId ?? null,
                    amount,
                    currency: currencyCode,
                    currencyCode,
                    exchangeRate: fxRate,
                    foreignAmount: amount,
                    baseAmount,
                    notes: payload.notes || `تحصيل إلكتروني وارد (${provider})`,
                    journalEntryId: collectionJe.id,
                    documentStatus: "POSTED",
                  },
                });
              }

              // Record reconciled dispatch
              const dispatch = await tx.bankPaymentDispatch.create({
                data: {
                  dispatchNumber,
                  treasuryAccountId: treasury.id,
                  sourceVoucherType: "RECEIPT_VOUCHER",
                  sourceVoucherId: payload.invoiceNumber || payload.referenceId || "COLLECTION",
                  beneficiaryName: matchedCustomer?.nameAr || payload.customerCode || payload.customerPhone || "Inbound Payer",
                  beneficiaryAccountOrPhone: payload.customerPhone || "N/A",
                  amount,
                  feeAmount: 0,
                  currencyCode,
                  exchangeRate: fxRate,
                  baseAmount,
                  provider,
                  externalReferenceId: payload.referenceId || eventId || fallbackHash,
                  status: "RECONCILED",
                  rawResponseJson: JSON.stringify(payload),
                  idempotencyKey,
                  journalEntryId: collectionJe.id,
                  executedById: validUserId,
                  executedByName: `Gateway Webhook (${provider})`,
                  executedAt: now,
                },
              });

              // Update Treasury Account balance & balanceYER atomically in treasury native currency + base YER
              const trCur = (treasury.currencyCode || treasury.currency || "YER").toUpperCase();
              const trRate = trCur === "YER" ? 1 : await getExchangeRateToYER(tx, trCur, now);
              const balanceInc = dDiv(baseAmount, trRate, 4);
              await tx.treasuryAccount.update({
                where: { id: treasury.id },
                data: {
                  balance: dAdd(treasury.balance, balanceInc, 4),
                  balanceYER: dAdd(treasury.balanceYER, baseAmount, 4),
                },
              });

              return {
                ok: true,
                dispatchId: dispatch.id,
                message: `Inbound collection reconciled successfully (${dispatch.dispatchNumber}).`,
              };
            });
          }

          /**
           * Generates bulk bank/wallet transfer files (.xlsx / .csv) adhering to bank-specified batch templates.
           */
          export function exportBulkBankTransferFile(input: {
            treasuryAccountId: string;
            treasuryName?: string;
            provider?: string;
            items: Array<{
              beneficiaryName: string;
              accountOrPhone: string;
              amount: number;
              currencyCode?: string;
              reference?: string;
              notes?: string;
            }>;
            format?: "xlsx" | "csv";
            tenantSlug?: string | null;
            exportedBy?: ExportActorMeta | null;
          }): { filename: string; buffer: Buffer; count: number; totalAmount: number } {
            const { treasuryName = "UAS Bank", provider = "BANK", items, format = "xlsx" } = input;
            void treasuryName;
            const sig = resolveExportSignature({
              actor: input.exportedBy,
              tenantSlug: input.tenantSlug ?? input.exportedBy?.tenantSlug,
            });

            const rows = items.map((it, idx) => ({
              "رقم التسلسل / Serial": idx + 1,
              "اسم المستفيد / Beneficiary Name": it.beneficiaryName,
              "رقم الحساب أو المحفظة / IBAN or Account": it.accountOrPhone,
              "المبلغ / Amount": Number(it.amount) || 0,
              "العملة / Currency": it.currencyCode || "YER",
              "المرجع / Reference": it.reference || `BATCH-${Date.now().toString().slice(-4)}-${idx + 1}`,
              "البيان / Narration": it.notes || "مستحقات دفعات UAS",
            }));

            const wb = XLSX.utils.book_new();
            wb.Workbook = { Views: [{ RTL: true }] };
            const ws = XLSX.utils.json_to_sheet(rows.length > 0 ? rows : [{ "الحالة": "لا توجد عناصر" }]);
            ws["!views"] = [{ rightToLeft: true }];

            // Numeric formatting for amount column
            if (rows.length > 0) {
              const headers = Object.keys(rows[0]);
              const amtIdx = headers.indexOf("المبلغ / Amount");
              if (amtIdx !== -1) {
                for (let r = 1; r <= rows.length; r++) {
                  const cellRef = XLSX.utils.encode_cell({ r, c: amtIdx });
                  if (ws[cellRef]) ws[cellRef].z = "#,##0.00";
                }
              }
            }

            const timestamp = new Date().toISOString().slice(0, 10);
            const ext = format === "csv" ? "csv" : "xlsx";
            const filename = `UAS-${sig.tenantSlug}-PayoutBatch-${provider}-${timestamp}.${ext}`;

            if (format === "csv") {
              XLSX.utils.book_append_sheet(wb, ws, "Payout Batch");
              const csvBody = XLSX.utils.sheet_to_csv(ws);
              const footer = [
                "",
                "",
                `"توقيع وبيانات المُصدِر / Export Issuer Signature"`,
                `"اسم المستخدم / Username","${sig.username.replace(/"/g, '""')}","الاسم / Display Name","${sig.displayName.replace(/"/g, '""')}"`,
                `"المسمى / Title","${sig.titleAr.replace(/"/g, '""')} (${sig.titleEn})"`,
                `"مساحة العمل / Workspace","${sig.tenantName.replace(/"/g, '""')} (${sig.tenantSlug})"`,
                `"تاريخ ووقت التصدير / Exported At","${sig.exportedAtDisplay}"`,
              ].join("\n");
              const buf = Buffer.from(`\uFEFF${csvBody}\n${footer}\n`, "utf8");
              const totalAmount = items.reduce((acc, it) => acc + (Number(it.amount) || 0), 0);
              return { filename, buffer: buf, count: items.length, totalAmount };
            }

            XLSX.utils.sheet_add_aoa(
              ws,
              [
                ["توقيع وبيانات المُصدِر / Export Issuer Signature"],
                ["اسم المستخدم / Username", sig.username, "الاسم / Display Name", sig.displayName],
                ["المسمى / Title", `${sig.titleAr} (${sig.titleEn})`],
                ["مساحة العمل / Workspace", `${sig.tenantName} (${sig.tenantSlug})`],
                ["تاريخ ووقت التصدير / Exported At", sig.exportedAtDisplay],
              ],
              { origin: { r: Math.max(2, rows.length + 3), c: 0 } }
            );
            XLSX.utils.book_append_sheet(wb, ws, "Payout Batch");
            XLSX.utils.book_append_sheet(
              wb,
              XLSX.utils.json_to_sheet([
                { "الحقل": "اسم المستخدم / Username", "القيمة": sig.username },
                { "الحقل": "الاسم / Display Name", "القيمة": sig.displayName },
                { "الحقل": "المسمى / Title", "القيمة": `${sig.titleAr} (${sig.titleEn})` },
                { "الحقل": "مساحة العمل / Workspace", "القيمة": `${sig.tenantName} (${sig.tenantSlug})` },
                { "الحقل": "تاريخ التصدير", "القيمة": sig.exportedAtDisplay },
              ]),
              "توقيع المُصدِر"
            );
            const buf = XLSX.write(wb, { bookType: "xlsx", type: "buffer" }) as Buffer;
            const totalAmount = items.reduce((acc, it) => acc + (Number(it.amount) || 0), 0);

            return {
              filename,
              buffer: buf,
              count: items.length,
              totalAmount,
            };
          }

          /**
           * Automatically reconciles bank/wallet statement rows against UAS posted entries & dispatches.
           */
          export async function autoReconcileStatementRows(input: {
            treasuryAccountId: string;
            statementRows: StatementRowInput[];
          }): Promise<StatementReconcileResult> {
            const { treasuryAccountId, statementRows } = input;

            const [dispatches, treasury] = await Promise.all([
              prisma.bankPaymentDispatch.findMany({
                where: { treasuryAccountId },
                orderBy: { createdAt: "desc" },
                take: 500,
              }),
              prisma.treasuryAccount.findUnique({
                where: { id: treasuryAccountId },
                select: { id: true, accountId: true },
              }),
            ]);

            const glLines = treasury?.accountId
              ? await prisma.journalEntryLine.findMany({
                  where: {
                    accountId: treasury.accountId,
                    journalEntry: {
                      status: "POSTED",
                      documentStatus: "POSTED",
                      isReversed: false,
                      entryType: { not: "YEAR_END_CLOSING" },
                    },
                  },
                  include: {
                    journalEntry: {
                      select: { id: true, entryNumber: true, reference: true, narrationAr: true, date: true },
                    },
                  },
                  orderBy: { journalEntry: { date: "desc" } },
                  take: 500,
                })
              : [];

            const matchedRows: StatementReconcileResult["matchedRows"] = [];
            const unmatchedInUas: StatementRowInput[] = [];
            const matchedDispatchIds = new Set<string>();
            const matchedJeLineIds = new Set<string>();
            const details: StatementReconcileResult["details"] = [];

            let totalStatementCredit = 0;
            let totalStatementDebit = 0;
            let totalMatchedAmount = 0;
            let unmatchedUasTotal = 0;

            for (const row of statementRows) {
              const rowAmt = Number(row.credit || row.debit) || 0;
              if (row.credit) totalStatementCredit += Number(row.credit);
              if (row.debit) totalStatementDebit += Number(row.debit);
              const refLower = (row.referenceId || "").trim().toLowerCase();

              // 1. Try matching BankPaymentDispatch by externalReferenceId
              let match = refLower
                ? dispatches.find(
                    (d) =>
                      d.externalReferenceId &&
                      d.externalReferenceId.toLowerCase() === refLower &&
                      !matchedDispatchIds.has(d.id)
                  )
                : null;

              if (match) {
                matchedDispatchIds.add(match.id);
                if (match.journalEntryId) {
                  const linkedGl = glLines.find((gl) => gl.journalEntryId === match!.journalEntryId);
                  if (linkedGl) matchedJeLineIds.add(linkedGl.id);
                }
                totalMatchedAmount = dAdd(totalMatchedAmount, match.amount, 4);
                matchedRows.push({
                  statementRow: row,
                  dispatchId: match.id,
                  dispatchNumber: match.dispatchNumber,
                  journalEntryId: match.journalEntryId || undefined,
                  externalReferenceId: match.externalReferenceId || undefined,
                  matchedBy: "externalReferenceId",
                });
                details.push({
                  date: row.date,
                  referenceId: row.referenceId,
                  description: row.description,
                  amount: rowAmt,
                  status: "MATCHED",
                });
                continue;
              }

              // 2. Try matching BankPaymentDispatch by exact amount
              match = dispatches.find(
                (d) => Math.abs(Number(d.amount) - rowAmt) < 0.01 && !matchedDispatchIds.has(d.id)
              );

              if (match) {
                matchedDispatchIds.add(match.id);
                if (match.journalEntryId) {
                  const linkedGl = glLines.find((gl) => gl.journalEntryId === match!.journalEntryId);
                  if (linkedGl) matchedJeLineIds.add(linkedGl.id);
                }
                totalMatchedAmount = dAdd(totalMatchedAmount, match.amount, 4);
                matchedRows.push({
                  statementRow: row,
                  dispatchId: match.id,
                  dispatchNumber: match.dispatchNumber,
                  journalEntryId: match.journalEntryId || undefined,
                  externalReferenceId: match.externalReferenceId || undefined,
                  matchedBy: "amount_and_date",
                });
                details.push({
                  date: row.date,
                  referenceId: row.referenceId,
                  description: row.description,
                  amount: rowAmt,
                  status: "MATCHED",
                });
                continue;
              }

              // 3. GL-aware fallback: match POSTED JournalEntryLine on treasury.accountId (reference or amount+direction)
              const expectInflow = (Number(row.credit) || 0) > 0 && !(Number(row.debit) > 0);
              const expectOutflow = (Number(row.debit) || 0) > 0 && !(Number(row.credit) > 0);
              const glCandidates = glLines.filter((gl) => {
                if (matchedJeLineIds.has(gl.id)) return false;
                const dr = Number(gl.debitBase) || Number(gl.debit) || 0;
                const cr = Number(gl.creditBase) || Number(gl.credit) || 0;
                if (expectInflow) return Math.abs(dr - rowAmt) < 0.01 && cr === 0;
                if (expectOutflow) return Math.abs(cr - rowAmt) < 0.01 && dr === 0;
                return Math.abs(Math.abs(dr - cr) - rowAmt) < 0.01;
              });

              const glMatch =
                (refLower
                  ? glCandidates.find(
                      (gl) =>
                        gl.journalEntry.entryNumber.toLowerCase() === refLower ||
                        (gl.journalEntry.reference && gl.journalEntry.reference.toLowerCase() === refLower)
                    )
                  : undefined) ||
                glCandidates.find((gl) => {
                  const rowTs = new Date(row.date).getTime();
                  if (Number.isNaN(rowTs)) return true;
                  return Math.abs(gl.journalEntry.date.getTime() - rowTs) <= 5 * 86_400_000;
                });

              if (glMatch) {
                matchedJeLineIds.add(glMatch.id);
                totalMatchedAmount = dAdd(totalMatchedAmount, rowAmt, 4);
                matchedRows.push({
                  statementRow: row,
                  journalEntryId: glMatch.journalEntry.id,
                  entryNumber: glMatch.journalEntry.entryNumber,
                  externalReferenceId: glMatch.journalEntry.reference || undefined,
                  matchedBy: refLower ? "exact_match" : "amount_and_date",
                });
                details.push({
                  date: row.date,
                  referenceId: row.referenceId,
                  description: row.description,
                  amount: rowAmt,
                  status: "MATCHED",
                });
              } else {
                unmatchedInUas.push(row);
                unmatchedUasTotal = dAdd(unmatchedUasTotal, rowAmt, 4);
                details.push({
                  date: row.date,
                  referenceId: row.referenceId,
                  description: row.description,
                  amount: rowAmt,
                  status: "UNMATCHED_IN_SYSTEM",
                });
              }
            }

            if (matchedDispatchIds.size > 0) {
              await prisma.bankPaymentDispatch.updateMany({
                where: {
                  id: { in: Array.from(matchedDispatchIds) },
                  status: { in: ["EXECUTED", "PENDING_OTP"] },
                },
                data: { status: "RECONCILED" },
              });
            }

            // Find dispatches & GL movements in UAS that didn't appear in the bank statement
            const unmatchedDispatches = dispatches
              .filter((d) => !matchedDispatchIds.has(d.id) && d.status === "EXECUTED")
              .map((d) => ({
                dispatchId: d.id,
                dispatchNumber: d.dispatchNumber,
                amount: Number(d.amount),
                beneficiaryName: d.beneficiaryName,
                externalReferenceId: d.externalReferenceId,
                createdAt: d.createdAt.toISOString(),
              }));

            const dispatchJeIds = new Set(dispatches.map((d) => d.journalEntryId).filter(Boolean));
            const unmatchedGlEntries = glLines
              .filter((gl) => !matchedJeLineIds.has(gl.id) && !dispatchJeIds.has(gl.journalEntryId))
              .slice(0, 100);

            for (const d of unmatchedDispatches) {
              details.push({
                date: d.createdAt.slice(0, 10),
                referenceId: d.externalReferenceId || d.dispatchNumber,
                description: d.beneficiaryName,
                amount: d.amount,
                status: "UNMATCHED_IN_BANK",
              });
            }
            for (const gl of unmatchedGlEntries) {
              const amt = Math.abs((Number(gl.debitBase) || 0) - (Number(gl.creditBase) || 0));
              details.push({
                date: gl.journalEntry.date.toISOString().slice(0, 10),
                referenceId: gl.journalEntry.reference || gl.journalEntry.entryNumber,
                description: gl.journalEntry.narrationAr,
                amount: amt,
                status: "UNMATCHED_IN_BANK",
              });
            }

            const unmatchedBankTotal = dAdd(
              unmatchedDispatches.reduce((s, d) => dAdd(s, d.amount, 4), 0),
              unmatchedGlEntries.reduce((s, g) => dAdd(s, Math.abs((Number(g.debitBase) || 0) - (Number(g.creditBase) || 0)), 4), 0),
              4
            );
            const unmatchedBankCount = unmatchedDispatches.length + unmatchedGlEntries.length;

            return {
              treasuryAccountId,
              statementTotalRows: statementRows.length,
              matchedCount: matchedRows.length,
              matchedTotal: totalMatchedAmount,
              unmatchedInUasCount: unmatchedInUas.length,
              unmatchedUasCount: unmatchedInUas.length,
              unmatchedUasTotal,
              unmatchedInBankCount: unmatchedDispatches.length,
              unmatchedBankCount,
              unmatchedBankTotal,
              totalStatementCredit,
              totalStatementDebit,
              totalMatchedAmount,
              matchedRows,
              unmatchedInUas,
              unmatchedInBank: unmatchedDispatches,
              details,
            };
          }

