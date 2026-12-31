import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import {
  postJournalEntry,
  reverseJournalEntry,
  updateJournalEntry,
  type AttachmentInput,
  type JournalLineInput,
} from "@/lib/accounting/ledgerService";
import {
  authorizeApiAction,
  isCommercialPeriodLockError,
  jsonError,
  periodLockedError,
} from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";

export const dynamic = "force-dynamic";

function validateAttachmentInputs(raw: unknown): { ok: true; list?: AttachmentInput[] } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, list: undefined };
  if (!Array.isArray(raw)) {
    return { ok: false, message: "INVALID_ATTACHMENT_URL: تنسيق المرفقات غير صالح." };
  }
  const clean: AttachmentInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") {
      return { ok: false, message: "INVALID_ATTACHMENT_URL: بيانات المرفق غير صالحة." };
    }
    const rec = item as Record<string, unknown>;
    const fileUrl = String(rec.fileUrl || "").trim();
    const fileName = String(rec.fileName || "").trim();
    const fileType = String(rec.fileType || "application/pdf").trim();
    if (!fileUrl || fileUrl.startsWith("/attachments/")) {
      return {
        ok: false,
        message: "INVALID_ATTACHMENT_URL: لا يُسمح بروابط مرفقات وهمية؛ يجب رفع الملف فعلياً عبر /api/payments/attachments.",
      };
    }
    if (!fileUrl.startsWith("/api/") && !fileUrl.startsWith("https://")) {
      return {
        ok: false,
        message: "INVALID_ATTACHMENT_URL: مسار المرفق يجب أن يكون من خدمة المرفقات المعتمدة.",
      };
    }
    clean.push({ fileName: fileName || "attachment", fileUrl, fileType });
  }
  return { ok: true, list: clean };
}

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "accounting", action: "view" });
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(req.url);
    const projectId = searchParams.get("projectId");
    const subProjectId = searchParams.get("subProjectId");
    const accountId = searchParams.get("accountId");
    const status = searchParams.get("status");
    const fromDate = searchParams.get("fromDate");
    const toDate = searchParams.get("toDate");
    const search = searchParams.get("search")?.trim();
    const rawTake = Number(searchParams.get("limit") || searchParams.get("take") || 200);
    const take = Number.isFinite(rawTake) && rawTake > 0 ? Math.min(500, Math.floor(rawTake)) : 200;
    const rawSkip = Number(searchParams.get("offset") || searchParams.get("skip") || 0);
    const skip = Number.isFinite(rawSkip) && rawSkip >= 0 ? Math.floor(rawSkip) : 0;
    const cursor = (searchParams.get("cursor") || "").trim() || null;

    const dateFilter: { gte?: Date; lte?: Date } = {};
    if (fromDate) dateFilter.gte = new Date(fromDate);
    if (toDate) {
      const end = new Date(toDate);
      if (toDate.length <= 10) end.setUTCHours(23, 59, 59, 999);
      dateFilter.lte = end;
    }

    const entries = await prisma.journalEntry.findMany({
      where: {
        ...(projectId && projectId !== "ALL" ? { projectId } : {}),
        ...(subProjectId && subProjectId !== "ALL"
          ? {
            OR: [
              { subProjectId },
              { lines: { some: { subProjectId } } },
            ],
          }
          : {}),
        ...(status && status !== "ALL" ? { status } : {}),
        ...(fromDate || toDate ? { date: dateFilter } : {}),
        ...(accountId && accountId !== "ALL"
          ? { lines: { some: { accountId } } }
          : {}),
        ...(search
          ? {
            OR: [
              { entryNumber: { contains: search } },
              { reference: { contains: search } },
              { narrationAr: { contains: search } },
            ],
          }
          : {}),
      },
      include: {
        project: { select: { id: true, code: true, nameAr: true, nameEn: true } },
        subProject: { select: { id: true, code: true, nameAr: true, nameEn: true } },
        createdBy: { select: { id: true, name: true, role: true } },
        attachments: true,
        lines: {
          include: {
            account: { select: { id: true, code: true, nameAr: true, nameEn: true, type: true, level: true } },
            project: { select: { id: true, code: true, nameAr: true } },
            subProject: { select: { id: true, code: true, nameAr: true } },
            harvestCycle: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: [{ date: "desc" }, { entryNumber: "desc" }, { id: "desc" }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : { skip }),
      take: take + 1,
    });

    const hasMore = entries.length > take;
    const pageRows = hasMore ? entries.slice(0, take) : entries;
    const nextCursor = hasMore && pageRows.length > 0 ? pageRows[pageRows.length - 1].id : null;

    let totalDebitAll = 0;
    let totalCreditAll = 0;

    const mapped = pageRows.map((e) => {
      const dr = e.lines.reduce((s, l) => s + Number(l.debitBase), 0);
      const cr = e.lines.reduce((s, l) => s + Number(l.creditBase), 0);
      if (e.status === "POSTED") {
        totalDebitAll += dr;
        totalCreditAll += cr;
      }
      return {
        id: e.id,
        entryNumber: e.entryNumber,
        date: e.date.toISOString(),
        reference: e.reference,
        narrationAr: e.narrationAr,
        narrationEn: e.narrationEn,
        status: e.status,
        documentStatus: e.documentStatus,
        entryType: e.entryType,
        isReversed: e.isReversed,
        reversedByEntryId: e.reversedByEntryId,
        sourceType: e.sourceType,
        projectId: e.projectId,
        project: e.project,
        subProjectId: e.subProjectId,
        subProject: e.subProject,
        createdBy: e.createdBy,
        attachments: e.attachments,
        totalDebitBase: dr,
        totalCreditBase: cr,
        isBalanced: Math.abs(dr - cr) <= 0.005,
        lines: e.lines.map((l) => ({
          id: l.id,
          accountId: l.accountId,
          account: l.account,
          debit: Number(l.debit),
          credit: Number(l.credit),
          currency: l.currency,
          exchangeRate: Number(l.exchangeRate),
          debitBase: Number(l.debitBase),
          creditBase: Number(l.creditBase),
          memo: l.memo,
          projectId: l.projectId,
          project: l.project,
          subProjectId: l.subProjectId,
          subProject: l.subProject,
          harvestCycleId: l.harvestCycleId,
          harvestCycle: l.harvestCycle,
        })),
      };
    });

    return NextResponse.json({
      entries: mapped,
      summary: {
        count: mapped.length,
        totalDebitBase: totalDebitAll,
        totalCreditBase: totalCreditAll,
        isLedgerBalanced: Math.abs(totalDebitAll - totalCreditAll) <= 0.005,
      },
      pagination: { take, skip: cursor ? 0 : skip, hasMore, nextCursor },
    });
  } catch (error) {
    console.error("GET /api/accounting/journal error:", error);
    return jsonError("تعذر تحميل قيود دفتر اليومية", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      const body = (await r.json()) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, r, {
        moduleId: "ledger",
        action: "post",
        dateChanged: Boolean(body.date),
      });
      if (!auth.ok) return auth.response;
      const actor = auth.actor;

      if (body.action === "REVERSE") {
        const journalEntryId = String(body.journalEntryId || "").trim();
        if (!journalEntryId) return jsonError("معرف القيد مطلوب للعكس", 400);
        const reversal = await reverseJournalEntry({
          journalEntryId,
          createdById: actor.userId ?? undefined,
          reason: String(body.reason || "عكس قيد من دفتر اليومية"),
        });
        return NextResponse.json({ entry: reversal }, { status: 201 });
      }

      const narrationAr = String(body.narrationAr || "").trim();
      const narrationEn = body.narrationEn ? String(body.narrationEn).trim() : undefined;
      const reference = body.reference ? String(body.reference).trim() : undefined;
      const projectId = body.projectId && body.projectId !== "ALL" ? String(body.projectId) : null;
      const subProjectId =
        body.subProjectId && body.subProjectId !== "ALL" ? String(body.subProjectId) : null;
      const date = body.date ? String(body.date) : new Date().toISOString();
      const lines = Array.isArray(body.lines) ? (body.lines as JournalLineInput[]) : [];
      const attCheck = validateAttachmentInputs(body.attachments);
      if (!attCheck.ok) {
        return jsonError(attCheck.message, 400);
      }
      const attachments = attCheck.list;

      if (!narrationAr) {
        return jsonError("يرجى إدخال البيان المحاسبي للقيد", 400);
      }

      const rawEntryType = String(body.entryType || "NORMAL").trim().toUpperCase();
      if (rawEntryType === "OPENING") {
        return jsonError(
          "OPENING_ENTRY_FORBIDDEN: قيود الأرصدة الافتتاحية تُنشأ فقط عبر الترحيل السنوي أو تأسيس النظام / Opening entries cannot be posted via manual journal endpoint.",
          403
        );
      }
      const entryType = rawEntryType === "ADJUSTMENT" ? "ADJUSTMENT" : "NORMAL";
      const wantsSoftOverride = Boolean(body.allowLockedAdjustment);
      const canOverrideSoft = actor.userRole === "SUPER_ADMIN" || actor.userRole === "CHIEF_ACCOUNTANT";
      if (wantsSoftOverride && !canOverrideSoft) {
        return jsonError("SOFT_CLOSE_OVERRIDE_FORBIDDEN: يتطلب ترحيل قيود التسوية في الفترة المقفلة صلاحية رئيس حسابات أو مدير نظام.", 403);
      }

      const entry = await postJournalEntry({
        date,
        reference,
        narrationAr,
        narrationEn,
        projectId,
        subProjectId,
        costCenterId: body.costCenterId ? String(body.costCenterId) : null,
        createdById: actor.userId ?? undefined,
        sourceType: "MANUAL",
        entryType,
        allowLockedAdjustment: (wantsSoftOverride || entryType === "ADJUSTMENT") && canOverrideSoft,
        autoReverseNextPeriod: Boolean(body.autoReverseNextPeriod),
        autoReverseDate: body.autoReverseDate ? String(body.autoReverseDate) : undefined,
        status: "POSTED",
        lines,
        attachments,
      });

      return NextResponse.json({ entry }, { status: 201 });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "تعذر ترحيل القيد المحاسبي";
      if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
      const status =
        msg.includes("CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN") ||
          msg.includes("ACCOUNT_INACTIVE_OR_ARCHIVED")
          ? 403
          : msg.includes("UNBALANCED") ||
            msg.includes("NON_POSTING") ||
            msg.includes("PENDING_APPROVAL_JOURNAL_IMMUTABLE") ||
            msg.includes("JOURNAL_ALREADY_REVERSED") ||
            msg.includes("SUBLEDGER_JOURNAL_REVERSAL_FORBIDDEN")
            ? 400
            : 500;
      return jsonError(msg, status);
    }
  });
});

async function handleJournalUpdate(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const id = String(body.id || "").trim();
    if (!id) return jsonError("معرف القيد مطلوب للتعديل", 400);

    const existing = await prisma.journalEntry.findUnique({ where: { id } });
    if (!existing) return jsonError("القيد المحاسبي غير موجود", 404);
    if (existing.status !== "DRAFT") {
      return jsonError(
        "POSTED_JOURNAL_IMMUTABLE: لا يمكن تعديل قيد مرحّل أو قيد بانتظار الاعتماد؛ يرجى استخدام القيد العكسي.",
        400
      );
    }
    if (body.attachments !== undefined) {
      const attCheck = validateAttachmentInputs(body.attachments);
      if (!attCheck.ok) return jsonError(attCheck.message, 400);
    }

    const dateChanged =
      body.date !== undefined &&
      String(body.date).slice(0, 10) !== existing.date.toISOString().slice(0, 10);

    const auth = await authorizeApiAction(body, req, {
      moduleId: "ledger",
      action: "post",
      dateChanged,
    });
    if (!auth.ok) return auth.response;

    const entry = await updateJournalEntry({
      id,
      date: body.date ? String(body.date) : undefined,
      reference: body.reference !== undefined ? String(body.reference) : undefined,
      narrationAr: body.narrationAr !== undefined ? String(body.narrationAr) : undefined,
      narrationEn: body.narrationEn !== undefined ? String(body.narrationEn) : undefined,
      projectId:
        body.projectId !== undefined
          ? body.projectId && body.projectId !== "ALL"
            ? String(body.projectId)
            : null
          : undefined,
      subProjectId:
        body.subProjectId !== undefined
          ? body.subProjectId && body.subProjectId !== "ALL"
            ? String(body.subProjectId)
            : null
          : undefined,
      lines: Array.isArray(body.lines) ? (body.lines as JournalLineInput[]) : undefined,
      createdById: auth.actor.userId ?? undefined,
    });

    return NextResponse.json({ entry });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر تعديل القيد المحاسبي";
    if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
    const status = msg.includes("NOT_FOUND") ? 404 : 400;
    return jsonError(msg, status);
  }
}

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  return withIdempotency(req, (r) => handleJournalUpdate(r), { failClosed: true });
});

export const PUT = withTenantRoute(async function PUT(req: NextRequest) {
  return withIdempotency(req, (r) => handleJournalUpdate(r), { failClosed: true });
});

