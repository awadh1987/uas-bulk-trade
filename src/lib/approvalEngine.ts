/**
 * Approval & Controlled Post-Posting Amendment Governance Engine (Mission 2 / Phase 5)
 * --------------------------------------------------------------------------
 * - Enforces configurable ApprovalRule matrix (module, actionType, minAmountBase,
 *   requiredRole, approverUserIdsJson, allowSelfApproval = false).
 * - Holds matching creations/GL postings in PENDING_APPROVAL until approved.
 * - Captures beforeSnapshotJson + afterSnapshotJson + reasonAr for post-posting
 *   amendments, computes field-by-field diffs, atomically applies approved
 *   amendments with revisionNumber increment, and logs immutable AuditLog rows.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { createWorkspaceDraft } from "@/lib/workspaceDraftsEngine";
import { emitNotification } from "@/lib/notifications/notificationService";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import {
  createWhatsAppDraftTx,
  triggerAutoWhatsAppAfterCommit,
} from "@/lib/whatsapp/outboxService";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import { dAdd, dDiv, dMul, dSub, toDecimalNumber } from "@/lib/decimalMath";

type Db = Prisma.TransactionClient | typeof prisma;

export const APPROVAL_ACTION_TYPES = [
  "CREATE_AND_POST",
  "GL_POSTING",
  "AMEND_POSTED_RECORD",
  "VOID_RECORD",
  "HIGH_VALUE_TRANSACTION",
  "FISCAL_YEAR_CLOSE",
  "PRICE_OFFER_OVERRIDE",
  "RETURN_SETTLEMENT",
  "STOCK_WRITE_OFF",
  "ASSET_DISPOSAL",
] as const;
export type ApprovalActionType = (typeof APPROVAL_ACTION_TYPES)[number];

export type ApprovalDecision = "APPROVED" | "REJECTED" | "RETURNED_FOR_EDIT";

export interface ApprovalActor {
  userId: string;
  userName: string;
  userRole: string;
}

export interface SnapshotFieldDiff {
  field: string;
  before: unknown;
  after: unknown;
}

export function safeJsonParse<T = Record<string, unknown>>(raw?: string | null): T {
  if (!raw) return {} as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return {} as T;
  }
}

export function computeSnapshotDiff(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined
): SnapshotFieldDiff[] {
  const b = before || {};
  const a = after || {};
  const keys = Array.from(new Set([...Object.keys(b), ...Object.keys(a)]));
  const diffs: SnapshotFieldDiff[] = [];
  for (const key of keys) {
    const bv = b[key];
    const av = a[key];
    if (JSON.stringify(bv) !== JSON.stringify(av)) {
      diffs.push({ field: key, before: bv ?? null, after: av ?? null });
    }
  }
  return diffs;
}

async function nextApprovalRequestNumber(tx: Db): Promise<string> {
  const year = new Date().getUTCFullYear();
  const prefix = `APR-${year}-`;
  const count = await tx.approvalRequest.count({
    where: { requestNumber: { startsWith: prefix } },
  });
  let seq = count + 1;
  for (; ;) {
    const candidate = `${prefix}${String(seq).padStart(4, "0")}`;
    const exists = await tx.approvalRequest.findUnique({
      where: { requestNumber: candidate },
      select: { id: true },
    });
    if (!exists) return candidate;
    seq++;
  }
}

async function resolveValidAuditUserId(tx: Db, requestedId?: string): Promise<string> {
  if (requestedId) {
    const u = await tx.user.findUnique({ where: { id: requestedId }, select: { id: true } });
    if (u) return u.id;
  }
  const fallback = await tx.user.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!fallback) throw new Error("NO_SYSTEM_USER_FOUND");
  return fallback.id;
}

// ============================================================================
// 1. Approval Rules Matrix CRUD & Evaluation
// ============================================================================

export async function listApprovalRules(client: Db = prisma) {
  return client.approvalRule.findMany({ orderBy: [{ module: "asc" }, { minAmountBase: "asc" }] });
}

export interface CreateApprovalRuleInput {
  module: string;
  actionType: string;
  minAmountBase?: number;
  currencyCode?: string;
  requiredRole?: string;
  approverUserIds?: string[];
  allowSelfApproval?: boolean;
  isActive?: boolean;
}

export async function createApprovalRule(input: CreateApprovalRuleInput, client: Db = prisma) {
  const mod = (input.module || "ACCOUNTING").toUpperCase();
  const actionType = (input.actionType || "GL_POSTING").toUpperCase();
  if (!(APPROVAL_ACTION_TYPES as readonly string[]).includes(actionType)) {
    throw new Error(`INVALID_APPROVAL_ACTION_TYPE:${actionType}`);
  }
  return client.approvalRule.create({
    data: {
      module: mod,
      actionType,
      minAmountBase: Math.max(0, Number(input.minAmountBase) || 0),
      currencyCode: (input.currencyCode || "YER").toUpperCase(),
      requiredRole: (input.requiredRole || "CHIEF_ACCOUNTANT").toUpperCase(),
      approverUserIdsJson: JSON.stringify(input.approverUserIds ?? []),
      allowSelfApproval: Boolean(input.allowSelfApproval),
      isActive: input.isActive !== undefined ? Boolean(input.isActive) : true,
    },
  });
}

export async function updateApprovalRule(
  id: string,
  input: Partial<CreateApprovalRuleInput>,
  client: Db = prisma
) {
  const existing = await client.approvalRule.findUnique({ where: { id } });
  if (!existing) throw new Error("APPROVAL_RULE_NOT_FOUND");
  return client.approvalRule.update({
    where: { id },
    data: {
      ...(input.module !== undefined ? { module: input.module.toUpperCase() } : {}),
      ...(input.actionType !== undefined ? { actionType: input.actionType.toUpperCase() } : {}),
      ...(input.minAmountBase !== undefined ? { minAmountBase: Math.max(0, Number(input.minAmountBase) || 0) } : {}),
      ...(input.currencyCode !== undefined ? { currencyCode: input.currencyCode.toUpperCase() } : {}),
      ...(input.requiredRole !== undefined ? { requiredRole: input.requiredRole.toUpperCase() } : {}),
      ...(input.approverUserIds !== undefined ? { approverUserIdsJson: JSON.stringify(input.approverUserIds) } : {}),
      ...(input.allowSelfApproval !== undefined ? { allowSelfApproval: Boolean(input.allowSelfApproval) } : {}),
      ...(input.isActive !== undefined ? { isActive: Boolean(input.isActive) } : {}),
    },
  });
}

export async function deleteApprovalRule(id: string, client: Db = prisma) {
  await client.approvalRule.delete({ where: { id } });
  return { deleted: true };
}

export async function findMatchingApprovalRule(
  params: { module: string; actionType: string; amountBase?: number },
  client: Db = prisma
) {
  const mod = params.module.toUpperCase();
  const act = params.actionType.toUpperCase();
  const amt = Math.max(0, Number(params.amountBase) || 0);
  const rules = await client.approvalRule.findMany({
    where: {
      module: mod,
      actionType: act,
      isActive: true,
      minAmountBase: { lte: amt },
    },
    orderBy: { minAmountBase: "desc" },
  });
  return rules[0] ?? null;
}

// ============================================================================
// 2. Submit Approval Requests & Post-Posting Amendments
// ============================================================================

async function setTargetDocumentStatus(
  tx: Db,
  targetType: string,
  targetId: string,
  documentStatus: string,
  extra?: { status?: string; incrementRevision?: boolean; patchFields?: Record<string, unknown> }
) {
  const data: Record<string, unknown> = { documentStatus };
  if (extra?.status) data.status = extra.status;
  if (extra?.incrementRevision) data.revisionNumber = { increment: 1 };
  if (extra?.patchFields) Object.assign(data, extra.patchFields);

  if (targetType === "JournalEntry") {
    await tx.journalEntry.updateMany({ where: { id: targetId }, data });
  } else if (targetType === "SalesInvoice") {
    await tx.salesInvoice.updateMany({ where: { id: targetId }, data });
  } else if (targetType === "VendorBill") {
    await tx.vendorBill.updateMany({ where: { id: targetId }, data });
  } else if (targetType === "ReceiptVoucher") {
    const safeData = { ...data };
    delete safeData.status;
    await tx.receiptVoucher.updateMany({ where: { id: targetId }, data: safeData });
  } else if (targetType === "PaymentVoucher") {
    const safeData = { ...data };
    delete safeData.status;
    await tx.paymentVoucher.updateMany({ where: { id: targetId }, data: safeData });
  } else if (targetType === "StockMovement") {
    const safeData = { ...data };
    delete safeData.status;
    await tx.stockMovement.updateMany({ where: { id: targetId }, data: safeData });
  } else if (targetType === "OperatingExpense") {
    await tx.operatingExpense.updateMany({ where: { id: targetId }, data: { documentStatus } });
  } else if (targetType === "WorkerWageEntry") {
    await tx.workerWageEntry.updateMany({ where: { id: targetId }, data: { documentStatus } });
  }
}

export interface EvaluateApprovalInput {
  module: string;
  actionType?: ApprovalActionType;
  targetType: string;
  targetId: string;
  documentNumber: string;
  summaryAr: string;
  summaryEn?: string;
  amountBase?: number;
  currencyCode?: string;
  afterSnapshot?: Record<string, unknown>;
  requestedById?: string | null;
  requestedByName?: string | null;
  skipApprovalCheck?: boolean;
  onlyIfRuleMatches?: boolean;
}

/**
 * Unified Approval Gate (Step 2.2):
 * Evaluates both `SystemSettings.requireApprovalWorkflow` and active `ApprovalRule`
 * thresholds for `(module, actionType, amountBase)`. When triggered inside an active
 * Prisma transaction `tx`, creates a PENDING `ApprovalRequest` and marks the target
 * document `PENDING_APPROVAL` atomically.
 */
export async function evaluateAndRouteApprovalTx(
  tx: Db,
  input: EvaluateApprovalInput
): Promise<{ requiresApproval: boolean; request: { id: string; requestNumber: string } | null }> {
  if (input.skipApprovalCheck) {
    return { requiresApproval: false, request: null };
  }

  const mod = (input.module || "ACCOUNTING").toUpperCase();
  const actionType: ApprovalActionType = input.actionType || "CREATE_AND_POST";
  const amountBase = Math.max(0, Number(input.amountBase) || 0);

  const settingsRow = await tx.systemSettings.findUnique({
    where: { id: "default" },
    select: { requireApprovalWorkflow: true },
  });
  const globalRequire = input.onlyIfRuleMatches ? false : Boolean(settingsRow?.requireApprovalWorkflow);

  let matchedRule = await findMatchingApprovalRule(
    { module: mod, actionType, amountBase },
    tx
  );
  if (!matchedRule && !input.onlyIfRuleMatches && actionType !== "GL_POSTING") {
    matchedRule = await findMatchingApprovalRule(
      { module: mod, actionType: "GL_POSTING", amountBase },
      tx
    );
  }
  if (!matchedRule && !input.onlyIfRuleMatches && actionType !== "HIGH_VALUE_TRANSACTION") {
    matchedRule = await findMatchingApprovalRule(
      { module: mod, actionType: "HIGH_VALUE_TRANSACTION", amountBase },
      tx
    );
  }

  if (!globalRequire && !matchedRule) {
    return { requiresApproval: false, request: null };
  }

  const requesterId = await resolveValidAuditUserId(tx, input.requestedById ?? undefined);
  let requesterName = input.requestedByName?.trim() || "";
  if (!requesterName) {
    const u = await tx.user.findUnique({
      where: { id: requesterId },
      select: { fullName: true, name: true },
    });
    requesterName = u?.fullName || u?.name || "مستخدم النظام";
  }

  const requestNumber = await nextApprovalRequestNumber(tx);
  const request = await tx.approvalRequest.create({
    data: {
      requestNumber,
      ruleId: matchedRule?.id ?? null,
      module: mod,
      actionType,
      targetType: input.targetType,
      targetId: input.targetId,
      documentNumber: input.documentNumber,
      summaryAr: input.summaryAr,
      summaryEn: input.summaryEn || input.summaryAr,
      amountBase,
      currencyCode: (input.currencyCode || "YER").toUpperCase(),
      beforeSnapshotJson: null,
      afterSnapshotJson: JSON.stringify(input.afterSnapshot ?? {}),
      reasonAr: globalRequire
        ? "تتطلب سياسة المنظومة اعتماد المراجعة قبل الترحيل النهائي"
        : `تجاوز حد قاعدة الاعتماد (${matchedRule?.requiredRole || "CHIEF_ACCOUNTANT"})`,
      status: "PENDING",
      requestedById: requesterId,
      requestedByName: requesterName,
    },
    select: { id: true, requestNumber: true },
  });

  await setTargetDocumentStatus(
    tx,
    input.targetType,
    input.targetId,
    "PENDING_APPROVAL",
    input.targetType === "JournalEntry" ||
      input.targetType === "SalesInvoice" ||
      input.targetType === "VendorBill"
      ? { status: "PENDING_APPROVAL" }
      : undefined
  );

  await emitNotification(
    {
      eventType: "APPROVAL_REQUIRED",
      channel: "approvals",
      severity: "WARNING",
      titleAr: `طلب اعتماد مالي جديد (${requestNumber})`,
      titleEn: `Approval Required (${requestNumber})`,
      messageAr: `${input.summaryAr} — مقدم الطلب: ${requesterName}`,
      messageEn: `${input.summaryEn || input.summaryAr} — Requested by: ${requesterName}`,
      targetTab: "audit",
      targetEntityType: "ApprovalRequest",
      targetEntityId: request.id,
      actorUserId: requesterId,
      metadata: { requestNumber, module: mod, actionType, amountBase },
    },
    tx
  );

  return { requiresApproval: true, request };
}

export interface SubmitApprovalRequestInput {
  module: string;
  actionType: ApprovalActionType;
  targetType: string;
  targetId: string;
  documentNumber: string;
  summaryAr: string;
  summaryEn?: string;
  amountBase?: number;
  currencyCode?: string;
  beforeSnapshot?: Record<string, unknown> | null;
  afterSnapshot: Record<string, unknown>;
  reasonAr?: string | null;
  actor: ApprovalActor;
}

export async function submitApprovalRequest(
  input: SubmitApprovalRequestInput,
  client: typeof prisma = prisma
) {
  const tenantSlug = getActiveTenantSlug();
  const { approvalPayload, urgentWaDraftId } = await client.$transaction(async (tx) => {
    const mod = input.module.toUpperCase();
    const rule = await findMatchingApprovalRule(
      { module: mod, actionType: input.actionType, amountBase: input.amountBase ?? 0 },
      tx
    );
    const requestNumber = await nextApprovalRequestNumber(tx);

    const request = await tx.approvalRequest.create({
      data: {
        requestNumber,
        ruleId: rule?.id ?? null,
        module: mod,
        actionType: input.actionType,
        targetType: input.targetType,
        targetId: input.targetId,
        documentNumber: input.documentNumber,
        summaryAr: input.summaryAr,
        summaryEn: input.summaryEn || input.summaryAr,
        amountBase: Number(input.amountBase) || 0,
        currencyCode: (input.currencyCode || "YER").toUpperCase(),
        beforeSnapshotJson: input.beforeSnapshot ? JSON.stringify(input.beforeSnapshot) : null,
        afterSnapshotJson: JSON.stringify(input.afterSnapshot ?? {}),
        reasonAr: input.reasonAr?.trim() || null,
        status: "PENDING",
        requestedById: input.actor.userId,
        requestedByName: input.actor.userName,
      },
      include: { rule: true },
    });

    const isAmend = input.actionType === "AMEND_POSTED_RECORD";
    await setTargetDocumentStatus(
      tx,
      input.targetType,
      input.targetId,
      isAmend ? "AMENDMENT_PENDING" : "PENDING_APPROVAL",
      !isAmend && input.targetType === "JournalEntry" ? { status: "PENDING_APPROVAL" } : undefined
    );

    await emitNotification(
      {
        eventType: "APPROVAL_REQUIRED",
        channel: "approvals",
        severity: "WARNING",
        titleAr: `طلب اعتماد مالي جديد (${requestNumber})`,
        titleEn: `Approval Required (${requestNumber})`,
        messageAr: `${input.summaryAr} — مقدم الطلب: ${input.actor.userName}`,
        messageEn: `${input.summaryEn || input.summaryAr} — Requested by: ${input.actor.userName}`,
        targetTab: "audit",
        targetEntityType: "ApprovalRequest",
        targetEntityId: request.id,
        actorUserId: input.actor.userId,
        metadata: { requestNumber, module: mod, actionType: input.actionType, amountBase: input.amountBase ?? 0 },
      },
      tx
    );

    let waDraftId: string | null = null;
    try {
      const waCfg = await tx.tenantIntegrationSetting.findUnique({ where: { id: "whatsapp" } });
      const alertPhone = waCfg?.senderPhone?.trim();
      if (alertPhone) {
        const prof = await tx.enterpriseProfile.findUnique({ where: { id: "default" } });
        const draft = await createWhatsAppDraftTx(tx, {
          tenantSlug,
          idempotencyKey: `wa:approval:${request.id}`,
          eventType: "URGENT_APPROVAL_ALERT",
          recipientName: "إدارة الاعتماد والرقابة",
          recipientPhone: alertPhone,
          variables: {
            companyName: prof?.legalNameAr || "المنشأة",
            requestNumber,
            summaryAr: input.summaryAr,
            actorName: input.actor.userName,
            amountBase: Number(input.amountBase || 0).toLocaleString("en-US"),
            currency: (input.currencyCode || "YER").toUpperCase(),
          },
        });
        if (draft?.status === "QUEUED") waDraftId = draft.id;
      }
    } catch {
      // Non-fatal alert
    }

    return {
      urgentWaDraftId: waDraftId,
      approvalPayload: {
        ...request,
        beforeSnapshot: input.beforeSnapshot ?? null,
        afterSnapshot: input.afterSnapshot,
        diffs: computeSnapshotDiff(input.beforeSnapshot, input.afterSnapshot),
      },
    };
  });

  if (urgentWaDraftId) {
    await triggerAutoWhatsAppAfterCommit(tenantSlug, urgentWaDraftId);
  }
  return approvalPayload;
}

export async function listApprovalRequests(
  filter: { status?: string; module?: string } = {},
  client: Db = prisma
) {
  const where: Prisma.ApprovalRequestWhereInput = {};
  if (filter.status && filter.status !== "ALL") where.status = filter.status.toUpperCase();
  if (filter.module && filter.module !== "ALL") where.module = filter.module.toUpperCase();

  const rows = await client.approvalRequest.findMany({
    where,
    include: { rule: true },
    orderBy: { createdAt: "desc" },
  });

  return rows.map((r) => {
    const beforeSnapshot = r.beforeSnapshotJson ? safeJsonParse(r.beforeSnapshotJson) : null;
    const afterSnapshot = safeJsonParse(r.afterSnapshotJson);
    return {
      ...r,
      beforeSnapshot,
      afterSnapshot,
      diffs: computeSnapshotDiff(beforeSnapshot, afterSnapshot),
    };
  });
}

// ============================================================================
// 3. Decision Execution Engine (APPROVE / REJECT / RETURN_FOR_EDIT)
// ============================================================================

export async function decideApprovalRequest(
  input: {
    requestId: string;
    decision: ApprovalDecision;
    reviewNotes?: string | null;
    reviewer: ApprovalActor;
  },
  client: typeof prisma = prisma
) {
  return client.$transaction(async (tx) => {
    // Concurrency State Guard: Atomically lock request with WHERE status = 'PENDING'
    const guarded = await tx.approvalRequest.updateMany({
      where: { id: input.requestId, status: "PENDING" },
      data: { status: input.decision },
    });
    if (guarded.count === 0) {
      const existing = await tx.approvalRequest.findUnique({ where: { id: input.requestId } });
      if (!existing) throw new Error("APPROVAL_REQUEST_NOT_FOUND");
      throw new Error(`APPROVAL_ALREADY_DECIDED: تم البت في هذا الطلب مسبقاً (${existing.status})`);
    }

    const req = await tx.approvalRequest.findUniqueOrThrow({
      where: { id: input.requestId },
      include: { rule: true },
    });

    const allowSelf = req.rule?.allowSelfApproval ?? false;
    if (!allowSelf && input.reviewer.userId === req.requestedById) {
      throw new Error(
        "SELF_APPROVAL_FORBIDDEN: لا يسمح لمقدم الطلب باعتماد طلبه بنفسه وفق سياسة الحوكمة."
      );
    }

    // Role / explicit approver authorization check
    if (req.rule && input.reviewer.userRole !== "SUPER_ADMIN") {
      const explicitApprovers = safeJsonParse<string[]>(req.rule.approverUserIdsJson);
      const allowedByRole =
        input.reviewer.userRole.toUpperCase() === req.rule.requiredRole.toUpperCase();
      const allowedByUser =
        Array.isArray(explicitApprovers) && explicitApprovers.includes(input.reviewer.userId);
      if (!allowedByRole && !allowedByUser) {
        throw new Error(
          `APPROVAL_ROLE_REQUIRED: يتطلب هذا الاعتماد صلاحية (${req.rule.requiredRole}) أو مدير النظام.`
        );
      }
    } else if (!req.rule) {
      const reviewerRole = input.reviewer.userRole.toUpperCase();
      if (reviewerRole !== "SUPER_ADMIN" && reviewerRole !== "CHIEF_ACCOUNTANT") {
        throw new Error(
          "APPROVAL_ROLE_REQUIRED: الاعتماد بدون قاعدة محددة يتطلب صلاحية رئيس الحسابات أو مدير النظام."
        );
      }
    }

    const beforeSnapshot = req.beforeSnapshotJson ? safeJsonParse(req.beforeSnapshotJson) : null;
    const afterSnapshot = safeJsonParse(req.afterSnapshotJson);
    const isAmend = req.actionType === "AMEND_POSTED_RECORD";
    const auditUserId = await resolveValidAuditUserId(tx, input.reviewer.userId);

    let createdDraftId: string | null = null;

    if (input.decision === "APPROVED") {
      if (isAmend) {
        // Apply safe amended fields + increment revisionNumber
        const patchFields: Record<string, unknown> = {};
        if (req.targetType === "JournalEntry") {
          if (typeof afterSnapshot.narrationAr === "string") patchFields.narrationAr = afterSnapshot.narrationAr;
          if (typeof afterSnapshot.narrationEn === "string") patchFields.narrationEn = afterSnapshot.narrationEn;
          if (typeof afterSnapshot.reference === "string") patchFields.reference = afterSnapshot.reference;
        } else if (req.targetType === "SalesInvoice" || req.targetType === "VendorBill") {
          if (typeof afterSnapshot.notes === "string") patchFields.notes = afterSnapshot.notes;
        } else if (req.targetType === "ReceiptVoucher" || req.targetType === "PaymentVoucher") {
          if (typeof afterSnapshot.notes === "string") patchFields.notes = afterSnapshot.notes;
        }

        await setTargetDocumentStatus(tx, req.targetType, req.targetId, "POSTED", {
          incrementRevision: true,
          patchFields,
        });
      } else {
        // Enforce period & fiscal year lock at approval-posting time
        let postingDateToVerify: Date | null = null;
        if (req.targetType === "JournalEntry") {
          const je = await tx.journalEntry.findUnique({ where: { id: req.targetId }, select: { date: true, entryType: true } });
          if (je && je.entryType !== "YEAR_END_CLOSING" && je.entryType !== "OPENING") {
            postingDateToVerify = je.date;
          }
        } else if (req.targetType === "VendorBill") {
          const b = await tx.vendorBill.findUnique({ where: { id: req.targetId }, select: { date: true } });
          if (b) postingDateToVerify = b.date;
        } else if (req.targetType === "SalesInvoice") {
          const inv = await tx.salesInvoice.findUnique({ where: { id: req.targetId }, select: { date: true } });
          if (inv) postingDateToVerify = inv.date;
        } else if (req.targetType === "PaymentVoucher") {
          const pv = await tx.paymentVoucher.findUnique({ where: { id: req.targetId }, select: { date: true } });
          if (pv) postingDateToVerify = pv.date;
        } else if (req.targetType === "ReceiptVoucher") {
          const rv = await tx.receiptVoucher.findUnique({ where: { id: req.targetId }, select: { date: true } });
          if (rv) postingDateToVerify = rv.date;
        } else if (req.targetType === "OperatingExpense") {
          const exp = await tx.operatingExpense.findUnique({ where: { id: req.targetId }, select: { expenseDate: true } });
          if (exp?.expenseDate) postingDateToVerify = new Date(`${exp.expenseDate.slice(0, 10)}T12:00:00Z`);
        } else if (req.targetType === "WorkerWageEntry") {
          const w = await tx.workerWageEntry.findUnique({ where: { id: req.targetId }, select: { workDate: true } });
          if (w?.workDate) postingDateToVerify = new Date(`${w.workDate.slice(0, 10)}T12:00:00Z`);
        }
        if (postingDateToVerify && !Number.isNaN(postingDateToVerify.getTime())) {
          const canOverrideSoft =
            input.reviewer.userRole.toUpperCase() === "CHIEF_ACCOUNTANT" ||
            input.reviewer.userRole.toUpperCase() === "SUPER_ADMIN";
          await assertCommercialPostingDateOpenTx(tx, postingDateToVerify, {
            allowSoftCloseOverride: canOverrideSoft,
          });
        }

        // Approve creation / GL posting -> transition from PENDING_APPROVAL to POSTED
        await setTargetDocumentStatus(tx, req.targetType, req.targetId, "POSTED", {
          status:
            req.targetType === "JournalEntry" ||
              req.targetType === "SalesInvoice" ||
              req.targetType === "VendorBill"
              ? "POSTED"
              : undefined,
        });

        // Cascade approval posting to linked JournalEntry if this document held a PENDING_APPROVAL journal
        const linkLookup =
          req.targetType === "VendorBill"
            ? await tx.vendorBill.findUnique({ where: { id: req.targetId }, select: { journalEntryId: true } })
            : req.targetType === "SalesInvoice"
              ? await tx.salesInvoice.findUnique({ where: { id: req.targetId }, select: { journalEntryId: true, cogsJournalEntryId: true } })
              : req.targetType === "PaymentVoucher"
                ? await tx.paymentVoucher.findUnique({ where: { id: req.targetId }, select: { journalEntryId: true } })
                : req.targetType === "ReceiptVoucher"
                  ? await tx.receiptVoucher.findUnique({ where: { id: req.targetId }, select: { journalEntryId: true } })
                  : req.targetType === "OperatingExpense"
                    ? await tx.operatingExpense.findUnique({ where: { id: req.targetId }, select: { journalEntryId: true } })
                    : req.targetType === "WorkerWageEntry"
                      ? await tx.workerWageEntry.findUnique({ where: { id: req.targetId }, select: { journalEntryId: true } })
                      : null;
        if (linkLookup && "journalEntryId" in linkLookup && linkLookup.journalEntryId) {
          await tx.journalEntry.updateMany({
            where: { id: linkLookup.journalEntryId, status: "PENDING_APPROVAL" },
            data: { status: "POSTED", documentStatus: "POSTED" },
          });
        }
        if (linkLookup && "cogsJournalEntryId" in linkLookup && linkLookup.cogsJournalEntryId) {
          await tx.journalEntry.updateMany({
            where: { id: linkLookup.cogsJournalEntryId, status: "PENDING_APPROVAL" },
            data: { status: "POSTED", documentStatus: "POSTED" },
          });
        }
        if (req.targetType === "WorkerWageEntry") {
          await tx.journalEntry.updateMany({
            where: { sourceId: req.targetId, status: "PENDING_APPROVAL" },
            data: { status: "POSTED", documentStatus: "POSTED" },
          });
        }

        // Deferred VendorBill stock layer, PO status, and credit-note allocation on approval
        if (req.targetType === "VendorBill") {
          const bill = await tx.vendorBill.findUnique({
            where: { id: req.targetId },
            include: { items: true },
          });
          if (bill) {
            const isCreditNote = bill.billType === "CREDIT_NOTE";
            const hasPostedGrn = bill.purchaseOrderId
              ? Boolean(
                  await tx.goodsReceipt.findFirst({
                    where: { purchaseOrderId: bill.purchaseOrderId, journalEntryId: { not: null } },
                    select: { id: true },
                  })
                )
              : false;
            if (bill.isInventory && !hasPostedGrn && !isCreditNote && bill.items.length > 0) {
              const { recordStockLayerInTx } = await import("@/lib/inventoryGlBridge");
              const { convertToBaseQty } = await import("@/lib/multiUnitInventoryEngine");
              const defaultWh = await tx.warehouse.findFirst({ orderBy: { isDefault: "desc" } });
              const rate = toDecimalNumber(bill.exchangeRate) || 1;
              for (const it of bill.items) {
                if (!it.itemId) continue;
                const targetWhId = it.warehouseId || defaultWh?.id;
                if (!targetWhId) continue;
                const itemRec = await tx.inventoryItem.findUnique({
                  where: { id: it.itemId },
                  include: { conversions: true },
                });
                if (!itemRec) continue;
                let factor = 1;
                if (it.unitId && it.unitId !== itemRec.baseUnitId) {
                  const conv = itemRec.conversions.find((c) => c.unitId === it.unitId);
                  if (conv && Number(conv.factorToBase) > 0) factor = Number(conv.factorToBase);
                }
                const qtyBase = convertToBaseQty(toDecimalNumber(it.quantity), factor);
                const unitCostBase = dMul(dDiv(toDecimalNumber(it.netAmount), qtyBase || 1, 6), rate, 4);
                await recordStockLayerInTx(tx, {
                  itemId: it.itemId,
                  warehouseId: targetWhId,
                  enteredQty: toDecimalNumber(it.quantity),
                  enteredUnitId: it.unitId || itemRec.baseUnitId,
                  factorToBase: factor,
                  qtyBase,
                  unitCostBase,
                  movementType: "PURCHASE_IN",
                  referenceType: "BILL",
                  referenceId: bill.id,
                  projectId: bill.projectId,
                  costCenterId: bill.costCenterId,
                  date: bill.date,
                  postGl: false,
                });
              }
            }
            if (bill.purchaseOrderId && !isCreditNote) {
              await tx.purchaseOrder.update({
                where: { id: bill.purchaseOrderId },
                data: { status: "POSTED" },
              });
            }
            if (isCreditNote && bill.allocationsJson) {
              const allocList = safeJsonParse<Array<{ billId: string; amount: number }>>(bill.allocationsJson);
              if (Array.isArray(allocList)) {
                for (const alloc of allocList) {
                  const origBill = await tx.vendorBill.findUnique({ where: { id: alloc.billId } });
                  if (origBill && origBill.status !== "VOIDED") {
                    const nextPaid = dAdd(toDecimalNumber(origBill.paidAmount), Number(alloc.amount) || 0, 4);
                    const nextDue = Math.max(0, dSub(toDecimalNumber(origBill.totalAmount), nextPaid, 4));
                    await tx.vendorBill.update({
                      where: { id: origBill.id },
                      data: {
                        paidAmount: nextPaid,
                        balanceDue: nextDue,
                        status: nextDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
                      },
                    });
                  }
                }
              }
            }
          }
        }

        // Deferred SalesInvoice stock consumption, COGS JE, and credit-note allocation on approval
        if (req.targetType === "SalesInvoice") {
          const inv = await tx.salesInvoice.findUnique({
            where: { id: req.targetId },
            include: { items: true },
          });
          if (inv) {
            const isCreditNote = inv.invoiceType === "CREDIT_NOTE";
            if (!isCreditNote && !inv.cogsJournalEntryId && inv.items.some((it) => Boolean(it.itemId))) {
              const { consumeStockLayersOutTx } = await import("@/lib/inventoryGlBridge");
              const { convertToBaseQty } = await import("@/lib/multiUnitInventoryEngine");
              const { postJournalEntry } = await import("@/lib/accounting/ledgerService");
              const { parseAccountingSettings } = await import("@/lib/accountingSettings");
              const settingsRow = await tx.systemSettings.findUnique({ where: { id: "default" } });
              const controlAccounts = parseAccountingSettings(settingsRow).controlAccounts;
              const defaultWh = await tx.warehouse.findFirst({ orderBy: { isDefault: "desc" } });
              const cogsGlLines: Array<{
                accountId?: string;
                accountCode?: string;
                debit?: number;
                credit?: number;
                projectId?: string | null;
                subProjectId?: string | null;
                memo?: string;
              }> = [];

              for (const dbItem of inv.items) {
                if (!dbItem.itemId) continue;
                const itemRec = await tx.inventoryItem.findUnique({
                  where: { id: dbItem.itemId },
                  include: { conversions: true },
                });
                if (!itemRec || itemRec.itemType === "SERVICE") continue;
                const targetWhId = dbItem.warehouseId || itemRec.defaultWarehouseId || defaultWh?.id;
                if (!targetWhId) continue;
                let factor = 1;
                if (dbItem.unitId && dbItem.unitId !== itemRec.baseUnitId) {
                  const conv = itemRec.conversions.find((c) => c.unitId === dbItem.unitId);
                  if (conv && Number(conv.factorToBase) > 0) factor = Number(conv.factorToBase);
                }
                const qtyBase = convertToBaseQty(toDecimalNumber(dbItem.quantity), factor);
                const consumed = await consumeStockLayersOutTx(tx, {
                  itemId: itemRec.id,
                  warehouseId: targetWhId,
                  enteredQty: toDecimalNumber(dbItem.quantity),
                  enteredUnitId: dbItem.unitId || itemRec.baseUnitId,
                  factorToBase: factor,
                  qtyBase,
                  movementType: "SALE_OUT",
                  referenceType: "INVOICE",
                  referenceId: inv.invoiceNumber,
                  projectId: inv.projectId,
                  costCenterId: inv.costCenterId,
                  date: inv.date,
                  postGl: false,
                });
                await tx.salesInvoiceItem.update({
                  where: { id: dbItem.id },
                  data: { costOfGoodsSold: consumed.totalCost },
                });
                if (consumed.totalCost > 0.005) {
                  cogsGlLines.push({
                    ...(itemRec.cogsAccountId
                      ? { accountId: itemRec.cogsAccountId }
                      : { accountCode: controlAccounts.cogsInventoryAccount || controlAccounts.cogsAccount || "512201" }),
                    debit: consumed.totalCost,
                    projectId: inv.projectId,
                    subProjectId: inv.subProjectId ?? null,
                    memo: `تكلفة مبيعات ${itemRec.nameAr} (${inv.invoiceNumber})`,
                  });
                  cogsGlLines.push({
                    ...(itemRec.inventoryAccountId
                      ? { accountId: itemRec.inventoryAccountId }
                      : {
                        accountCode:
                          itemRec.itemType === "CONSUMABLE"
                            ? controlAccounts.inventoryInputsAccount || "113201"
                            : controlAccounts.inventoryAssetAccount || "113101",
                      }),
                    credit: consumed.totalCost,
                    projectId: inv.projectId,
                    subProjectId: inv.subProjectId ?? null,
                    memo: `تخفيض مخزون ${itemRec.nameAr} (${inv.invoiceNumber})`,
                  });
                }
              }

              if (cogsGlLines.length >= 2) {
                const cogsJe = await postJournalEntry({
                  tx,
                  date: inv.date,
                  costCenterId: inv.costCenterId,
                  reference: `COGS-${inv.invoiceNumber}`,
                  narrationAr: `تكلفة مبيعات المخزون - ${inv.invoiceNumber}`,
                  narrationEn: `Inventory COGS - ${inv.invoiceNumber}`,
                  sourceType: "SALES_INVOICE",
                  projectId: inv.projectId,
                  subProjectId: inv.subProjectId ?? null,
                  createdById: input.reviewer.userId,
                  status: "POSTED",
                  skipApprovalCheck: true,
                  lines: cogsGlLines,
                });
                await tx.salesInvoice.update({
                  where: { id: inv.id },
                  data: { cogsJournalEntryId: cogsJe.id },
                });
              }
            }
            if (isCreditNote && inv.allocationsJson) {
              const allocList = safeJsonParse<Array<{ invoiceId: string; amount: number }>>(inv.allocationsJson);
              if (Array.isArray(allocList)) {
                for (const alloc of allocList) {
                  const origInv = await tx.salesInvoice.findUnique({ where: { id: alloc.invoiceId } });
                  if (origInv && origInv.status !== "VOIDED") {
                    const nextPaid = dAdd(toDecimalNumber(origInv.paidAmount), Number(alloc.amount) || 0, 4);
                    const nextDue = Math.max(0, dSub(toDecimalNumber(origInv.totalAmount), nextPaid, 4));
                    await tx.salesInvoice.update({
                      where: { id: origInv.id },
                      data: {
                        paidAmount: nextPaid,
                        balanceDue: nextDue,
                        status: nextDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
                      },
                    });
                  }
                }
              }
            }
          }
        }

        if (
          req.targetType === "OperatingExpense" ||
          req.targetType === "WorkerWageEntry" ||
          req.targetType === "JournalEntry"
        ) {
          const { syncTreasuryBalancesFromGlTx } = await import("@/lib/accounting/ledgerService");
          await syncTreasuryBalancesFromGlTx(tx);
        }

        if (req.targetType === "PaymentVoucher") {
          const pv = await tx.paymentVoucher.findUnique({ where: { id: req.targetId } });
          if (pv) {
            const { getExchangeRateToYER, syncTreasuryBalancesFromGlTx } = await import(
              "@/lib/accounting/ledgerService"
            );
            const pvCurr = (pv.currency || "YER").toUpperCase();
            const pvDate = pv.date || new Date();
            const pvRate =
              Number(pv.exchangeRate) > 0 && pvCurr !== "YER"
                ? Number(pv.exchangeRate)
                : pvCurr === "YER"
                  ? 1
                  : await getExchangeRateToYER(tx, pvCurr, pvDate);
            const allocList = pv.allocationsJson
              ? safeJsonParse<Array<{ billId: string; amount: number }>>(pv.allocationsJson)
              : pv.billId
                ? [{ billId: pv.billId, amount: Number(pv.amount) }]
                : [];
            if (Array.isArray(allocList)) {
              for (const alloc of allocList) {
                const bill = await tx.vendorBill.findUnique({ where: { id: alloc.billId } });
                if (bill && bill.status !== "VOIDED") {
                  const bCurr = (bill.currency || "YER").toUpperCase();
                  const billRate =
                    bCurr === "YER" ? 1 : await getExchangeRateToYER(tx, bCurr, pvDate);
                  const amountInBillCurr =
                    pvCurr === bCurr
                      ? Number(alloc.amount)
                      : billRate > 0
                        ? (Number(alloc.amount) * pvRate) / billRate
                        : Number(alloc.amount);
                  const nextPaid =
                    Math.round((Number(bill.paidAmount) + amountInBillCurr) * 10000) / 10000;
                  const nextDue = Math.max(
                    0,
                    Math.round((Number(bill.totalAmount) - nextPaid) * 10000) / 10000
                  );
                  await tx.vendorBill.update({
                    where: { id: bill.id },
                    data: {
                      paidAmount: nextPaid,
                      balanceDue: nextDue,
                      status: nextDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
                    },
                  });
                }
              }
            }
            await syncTreasuryBalancesFromGlTx(tx);
          }
        }

        if (req.targetType === "ReceiptVoucher") {
          const rv = await tx.receiptVoucher.findUnique({ where: { id: req.targetId } });
          if (rv) {
            const { getExchangeRateToYER, syncTreasuryBalancesFromGlTx } = await import(
              "@/lib/accounting/ledgerService"
            );
            const rvCurr = (rv.currency || "YER").toUpperCase();
            const rvDate = rv.date || new Date();
            const rvRate =
              Number(rv.exchangeRate) > 0 && rvCurr !== "YER"
                ? Number(rv.exchangeRate)
                : rvCurr === "YER"
                  ? 1
                  : await getExchangeRateToYER(tx, rvCurr, rvDate);
            const allocList = rv.allocationsJson
              ? safeJsonParse<Array<{ invoiceId: string; amount: number }>>(rv.allocationsJson)
              : rv.invoiceId
                ? [{ invoiceId: rv.invoiceId, amount: Number(rv.amount) }]
                : [];
            if (Array.isArray(allocList)) {
              for (const alloc of allocList) {
                const inv = await tx.salesInvoice.findUnique({ where: { id: alloc.invoiceId } });
                if (inv && inv.status !== "VOIDED") {
                  const iCurr = (inv.currency || "YER").toUpperCase();
                  const invRate =
                    iCurr === "YER" ? 1 : await getExchangeRateToYER(tx, iCurr, rvDate);
                  const amountInInvCurr =
                    rvCurr === iCurr
                      ? Number(alloc.amount)
                      : invRate > 0
                        ? (Number(alloc.amount) * rvRate) / invRate
                        : Number(alloc.amount);
                  const nextPaid =
                    Math.round((Number(inv.paidAmount) + amountInInvCurr) * 10000) / 10000;
                  const nextDue = Math.max(
                    0,
                    Math.round((Number(inv.totalAmount) - nextPaid) * 10000) / 10000
                  );
                  await tx.salesInvoice.update({
                    where: { id: inv.id },
                    data: {
                      paidAmount: nextPaid,
                      balanceDue: nextDue,
                      status: nextDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
                    },
                  });
                }
              }
            }
            await syncTreasuryBalancesFromGlTx(tx);
          }
        }

        if (req.targetType === "ItemSpecialOffer") {
          await tx.itemSpecialOffer.updateMany({
            where: { id: req.targetId },
            data: { isActive: true },
          });
        }

        if (req.targetType === "ClientReturnRequest") {
          const snapActor = afterSnapshot.actor as { userId?: string | null; userRole?: string; userDisplay: string; tenantSlug: string } | undefined;
          const snapInput = afterSnapshot.input as Record<string, unknown> | undefined;
          if (snapActor && snapInput) {
            const { approveAndSettleReturnRequest } = await import("@/lib/ops/core2OpsService");
            await approveAndSettleReturnRequest(
              {
                userId: snapActor.userId ?? input.reviewer.userId,
                userRole: snapActor.userRole ?? input.reviewer.userRole,
                userDisplay: input.reviewer.userName,
                tenantSlug: snapActor.tenantSlug,
              },
              {
                ...(snapInput as unknown as Parameters<typeof approveAndSettleReturnRequest>[1]),
                returnId: req.targetId,
                skipApprovalCheck: true,
                tx,
              }
            );
          }
        }

        if (req.targetType === "ClientOrderPriceOverride") {
          const snapActor = afterSnapshot.actor as { userId?: string | null; userRole?: string; userDisplay: string; tenantSlug: string } | undefined;
          const snapInput = afterSnapshot.input as Record<string, unknown> | undefined;
          if (snapActor && snapInput) {
            const { confirmAndReserveOrder } = await import("@/lib/ops/core2OpsService");
            await confirmAndReserveOrder(
              {
                userId: snapActor.userId ?? input.reviewer.userId,
                userRole: snapActor.userRole ?? input.reviewer.userRole,
                userDisplay: input.reviewer.userName,
                tenantSlug: snapActor.tenantSlug,
              },
              {
                ...(snapInput as unknown as Parameters<typeof confirmAndReserveOrder>[1]),
                requestId: req.targetId,
                skipApprovalCheck: true,
                tx,
              }
            );
          }
        }

        if (req.targetType === "InventoryWriteOff") {
          const w = afterSnapshot as {
            tenantSlug?: string;
            itemId?: string;
            warehouseId?: string;
            variantId?: string | null;
            deltaBaseQty?: number;
            unitCostBase?: number;
            notes?: string;
            postingDate?: string;
          };
          if (w.itemId && w.warehouseId && typeof w.deltaBaseQty === "number" && w.deltaBaseQty < 0) {
            const { adjustStockBucketTx } = await import("@/lib/inventory/stockBucketEngine");
            const { postJournalEntry } = await import("@/lib/accounting/ledgerService");
            const adjRes = await adjustStockBucketTx(tx, {
              tenantSlug: w.tenantSlug || "default",
              itemId: w.itemId,
              warehouseId: w.warehouseId,
              variantId: w.variantId ?? null,
              deltaBaseQty: w.deltaBaseQty,
              unitCostBase: w.unitCostBase,
              notes: w.notes || `شطب مخزني معتمد (${req.requestNumber})`,
              postingDate: w.postingDate,
              actor: {
                userId: input.reviewer.userId,
                userRole: input.reviewer.userRole,
                userDisplay: input.reviewer.userName,
              },
            });
            const writeOffVal = Math.round(Math.abs(w.deltaBaseQty) * (w.unitCostBase || adjRes.avgUnitCostBase || 0) * 100) / 100;
            if (writeOffVal > 0.005) {
              const [defProj, whInfo] = await Promise.all([
                tx.project.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } }),
                tx.warehouse.findUnique({
                  where: { id: w.warehouseId },
                  select: { costCenterId: true, glAccountId: true },
                }),
              ]);
              const writeOffCcId = whInfo?.costCenterId ?? null;
              await postJournalEntry({
                tx,
                date: w.postingDate ? new Date(w.postingDate) : new Date(),
                reference: req.requestNumber,
                narrationAr: `اعتماد شطب / تسوية عجز مخزني (${req.documentNumber})`,
                narrationEn: `Approved Inventory Write-Off (${req.documentNumber})`,
                sourceType: "INVENTORY_MOVEMENT",
                sourceId: req.targetId,
                projectId: defProj?.id ?? null,
                costCenterId: writeOffCcId,
                createdById: input.reviewer.userId,
                status: "POSTED",
                skipApprovalCheck: true,
                lines: [
                  {
                    accountCode: "512301",
                    debit: writeOffVal,
                    costCenterId: writeOffCcId,
                    memo: `فروق تسوية وتلف مخزني - ${req.documentNumber}`,
                  },
                  {
                    ...(whInfo?.glAccountId ? { accountId: whInfo.glAccountId } : { accountCode: "113101" }),
                    credit: writeOffVal,
                    costCenterId: writeOffCcId,
                    memo: `تخفيض المخزون بالشطب - ${req.documentNumber}`,
                  },
                ],
              });
            }
          }
        }
      }

      await tx.auditLog.create({
        data: {
          userId: auditUserId,
          action: isAmend ? "AMENDMENT_APPROVED" : "APPROVAL_APPROVED",
          entity: req.targetType,
          entityId: req.targetId,
          details: {
            requestNumber: req.requestNumber,
            actionType: req.actionType,
            documentNumber: req.documentNumber,
            before: beforeSnapshot as Prisma.InputJsonValue,
            after: afterSnapshot as Prisma.InputJsonValue,
            reasonAr: req.reasonAr,
            reviewedBy: input.reviewer.userName,
            reviewNotes: input.reviewNotes || null,
          },
        },
      });
    } else if (input.decision === "REJECTED") {
      await setTargetDocumentStatus(
        tx,
        req.targetType,
        req.targetId,
        isAmend ? "POSTED" : "REJECTED",
        !isAmend && req.targetType === "JournalEntry" ? { status: "VOIDED" } : undefined
      );
      if (!isAmend) {
        // Void any linked PENDING_APPROVAL JournalEntry rows so rejected documents never leave orphan pending JEs
        if (req.targetType === "VendorBill") {
          const b = await tx.vendorBill.findUnique({ where: { id: req.targetId }, select: { journalEntryId: true } });
          if (b?.journalEntryId) {
            await tx.journalEntry.updateMany({
              where: { id: b.journalEntryId, status: "PENDING_APPROVAL" },
              data: { status: "VOIDED", documentStatus: "VOIDED" },
            });
          }
        } else if (req.targetType === "SalesInvoice") {
          const inv = await tx.salesInvoice.findUnique({ where: { id: req.targetId }, select: { journalEntryId: true, cogsJournalEntryId: true } });
          const jeIds = [inv?.journalEntryId, inv?.cogsJournalEntryId].filter((x): x is string => Boolean(x));
          if (jeIds.length > 0) {
            await tx.journalEntry.updateMany({
              where: { id: { in: jeIds }, status: "PENDING_APPROVAL" },
              data: { status: "VOIDED", documentStatus: "VOIDED" },
            });
          }
        } else if (req.targetType === "PaymentVoucher") {
          const pv = await tx.paymentVoucher.findUnique({ where: { id: req.targetId }, select: { journalEntryId: true } });
          if (pv?.journalEntryId) {
            await tx.journalEntry.updateMany({
              where: { id: pv.journalEntryId, status: "PENDING_APPROVAL" },
              data: { status: "VOIDED", documentStatus: "VOIDED" },
            });
          }
        } else if (req.targetType === "ReceiptVoucher") {
          const rv = await tx.receiptVoucher.findUnique({ where: { id: req.targetId }, select: { journalEntryId: true } });
          if (rv?.journalEntryId) {
            await tx.journalEntry.updateMany({
              where: { id: rv.journalEntryId, status: "PENDING_APPROVAL" },
              data: { status: "VOIDED", documentStatus: "VOIDED" },
            });
          }
        } else if (req.targetType === "OperatingExpense") {
          const exp = await tx.operatingExpense.findUnique({ where: { id: req.targetId }, select: { journalEntryId: true } });
          if (exp?.journalEntryId) {
            await tx.journalEntry.updateMany({
              where: { id: exp.journalEntryId, status: "PENDING_APPROVAL" },
              data: { status: "VOIDED", documentStatus: "VOIDED" },
            });
          }
        } else if (req.targetType === "WorkerWageEntry") {
          await tx.journalEntry.updateMany({
            where: { sourceId: req.targetId, status: "PENDING_APPROVAL" },
            data: { status: "VOIDED", documentStatus: "VOIDED" },
          });
        }
      }
      if (req.targetType === "ClientReturnRequest") {
        await tx.clientReturnRequest.updateMany({
          where: { id: req.targetId, status: "PENDING_APPROVAL" },
          data: { status: "REJECTED" },
        });
      }
      await tx.auditLog.create({
        data: {
          userId: auditUserId,
          action: "APPROVAL_REJECTED",
          entity: req.targetType,
          entityId: req.targetId,
          details: {
            requestNumber: req.requestNumber,
            reviewedBy: input.reviewer.userName,
            reviewNotes: input.reviewNotes || null,
          },
        },
      });
    } else if (input.decision === "RETURNED_FOR_EDIT") {
      await setTargetDocumentStatus(
        tx,
        req.targetType,
        req.targetId,
        isAmend ? "POSTED" : "DRAFT",
        !isAmend && req.targetType === "JournalEntry" ? { status: "DRAFT" } : undefined
      );
      const draft = await createWorkspaceDraft(
        {
          module: req.module,
          formType: req.targetType.toUpperCase(),
          entityId: req.targetId,
          titleAr: `معاد للتعديل: ${req.summaryAr}`,
          titleEn: `Returned for Edit: ${req.summaryEn || req.summaryAr}`,
          payload: { ...afterSnapshot, _reviewNotes: input.reviewNotes || "" },
          totalAmount: Number(req.amountBase),
          currencyCode: req.currencyCode,
          visibility: "SHARED_WORKSPACE",
          actor: {
            userId: req.requestedById,
            userName: req.requestedByName,
          },
        },
        tx
      );
      createdDraftId = draft.id;
    }

    const updated = await tx.approvalRequest.update({
      where: { id: req.id },
      data: {
        status: input.decision,
        reviewedById: input.reviewer.userId,
        reviewedByName: input.reviewer.userName,
        reviewNotes: input.reviewNotes?.trim() || null,
        reviewedAt: new Date(),
      },
      include: { rule: true },
    });

    await emitNotification(
      {
        eventType: "APPROVAL_DECIDED",
        channel: "approvals",
        severity: input.decision === "APPROVED" ? "SUCCESS" : "WARNING",
        titleAr:
          input.decision === "APPROVED"
            ? `تم اعتماد الطلب (${req.requestNumber})`
            : input.decision === "REJECTED"
              ? `تم رفض الطلب (${req.requestNumber})`
              : `تمت إعادة الطلب للتعديل (${req.requestNumber})`,
        titleEn:
          input.decision === "APPROVED"
            ? `Approval Approved (${req.requestNumber})`
            : input.decision === "REJECTED"
              ? `Approval Rejected (${req.requestNumber})`
              : `Approval Returned for Edit (${req.requestNumber})`,
        messageAr: `${req.summaryAr} — المراجع: ${input.reviewer.userName}`,
        messageEn: `${req.summaryEn || req.summaryAr} — Reviewed by: ${input.reviewer.userName}`,
        targetTab: "audit",
        targetEntityType: "ApprovalRequest",
        targetEntityId: req.id,
        recipientUserId: req.requestedById,
        actorUserId: input.reviewer.userId,
        metadata: {
          requestNumber: req.requestNumber,
          decision: input.decision,
          documentNumber: req.documentNumber,
        },
      },
      tx
    );

    return {
      request: {
        ...updated,
        beforeSnapshot,
        afterSnapshot,
        diffs: computeSnapshotDiff(beforeSnapshot, afterSnapshot),
      },
      createdDraftId,
    };
  });
}

export interface BaselineApprovalRuleTemplate {
  module: string;
  actionType: string;
  titleAr: string;
  titleEn: string;
  recommendedMinAmountBase: number;
  currencyCode: string;
  requiredRole: string;
  allowSelfApproval: boolean;
  defaultActive: false;
}

/**
 * Recommended governance approval templates (default disabled so existing manual workflows
 * remain 100% unblocked until an administrator explicitly enables rules for their organization).
 */
export const BASELINE_APPROVAL_RULE_TEMPLATES: readonly BaselineApprovalRuleTemplate[] = [
  {
    module: "ACCOUNTING",
    actionType: "GL_POSTING",
    titleAr: "اعتماد القيود اليومية اليدوية عالية القيمة",
    titleEn: "High-value Manual GL Posting Approval",
    recommendedMinAmountBase: 500000,
    currencyCode: "YER",
    requiredRole: "CHIEF_ACCOUNTANT",
    allowSelfApproval: false,
    defaultActive: false,
  },
  {
    module: "SALES",
    actionType: "RETURN_SETTLEMENT",
    titleAr: "اعتماد تسويات المرتجعات وإشعارات الدائن",
    titleEn: "Sales Return Settlement / Credit Note Approval",
    recommendedMinAmountBase: 100000,
    currencyCode: "YER",
    requiredRole: "CHIEF_ACCOUNTANT",
    allowSelfApproval: false,
    defaultActive: false,
  },
  {
    module: "INVENTORY",
    actionType: "STOCK_WRITE_OFF",
    titleAr: "اعتماد شطب العجز والتالف المخزني",
    titleEn: "Inventory Write-Off Approval",
    recommendedMinAmountBase: 50000,
    currencyCode: "YER",
    requiredRole: "CHIEF_ACCOUNTANT",
    allowSelfApproval: false,
    defaultActive: false,
  },
  {
    module: "TREASURY",
    actionType: "HIGH_VALUE_TRANSACTION",
    titleAr: "اعتماد سندات الصرف والتحويلات عالية القيمة",
    titleEn: "High-value Treasury Transaction Approval",
    recommendedMinAmountBase: 500000,
    currencyCode: "YER",
    requiredRole: "SUPER_ADMIN",
    allowSelfApproval: false,
    defaultActive: false,
  },
  {
    module: "PURCHASING",
    actionType: "CREATE_AND_POST",
    titleAr: "اعتماد فواتير وأوامر الشراء عالية القيمة",
    titleEn: "High-value Purchasing Approval",
    recommendedMinAmountBase: 1000000,
    currencyCode: "YER",
    requiredRole: "SUPER_ADMIN",
    allowSelfApproval: false,
    defaultActive: false,
  },
];

export async function getApprovalReadinessSummary(client: Db = prisma) {
  const rules = await listApprovalRules(client);
  const activeRules = rules.filter((r) => r.isActive);
  const configuredKeys = new Set(rules.map((r) => `${r.module}:${r.actionType}`));
  const activeKeys = new Set(activeRules.map((r) => `${r.module}:${r.actionType}`));

  return {
    totalRules: rules.length,
    activeRules: activeRules.length,
    manualFlowUnblocked: activeRules.length === 0,
    baselineTemplatesCount: BASELINE_APPROVAL_RULE_TEMPLATES.length,
    templates: BASELINE_APPROVAL_RULE_TEMPLATES.map((t) => {
      const key = `${t.module}:${t.actionType}`;
      return {
        ...t,
        configured: configuredKeys.has(key),
        active: activeKeys.has(key),
      };
    }),
  };
}

/**
 * Seeds missing baseline approval templates in `isActive: false` mode by default
 * so administrators can review and toggle them on without breaking manual workflows.
 */
export async function seedBaselineApprovalRules(
  opts: { activate?: boolean } = {},
  client: Db = prisma
) {
  const existing = await listApprovalRules(client);
  const existingKeys = new Set(existing.map((r) => `${r.module}:${r.actionType}`));
  const created = [];
  for (const tpl of BASELINE_APPROVAL_RULE_TEMPLATES) {
    const key = `${tpl.module}:${tpl.actionType}`;
    if (existingKeys.has(key)) continue;
    const rule = await createApprovalRule(
      {
        module: tpl.module,
        actionType: tpl.actionType,
        minAmountBase: tpl.recommendedMinAmountBase,
        currencyCode: tpl.currencyCode,
        requiredRole: tpl.requiredRole,
        approverUserIds: [],
        allowSelfApproval: tpl.allowSelfApproval,
        isActive: Boolean(opts.activate),
      },
      client
    );
    created.push(rule);
  }
  return { created, totalAfter: existing.length + created.length };
}
