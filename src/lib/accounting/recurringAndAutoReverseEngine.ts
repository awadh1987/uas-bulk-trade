import crypto from "node:crypto";
import { prisma } from "@/lib/prisma";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import {
  postJournalEntry,
  reverseJournalEntry,
  type JournalLineInput,
} from "./ledgerService";

function parseDateSafe(input?: Date | string): Date {
  if (!input) return new Date();
  if (input instanceof Date) return new Date(input.getTime());
  const str = String(input).trim();
  const d = str.length <= 10 ? new Date(`${str}T12:00:00.000Z`) : new Date(str);
  if (Number.isNaN(d.getTime())) throw new Error(`INVALID_DATE:${str}`);
  return d;
}

export function advanceRecurringRunDate(
  current: Date,
  frequency: "DAILY" | "WEEKLY" | "MONTHLY" | "QUARTERLY" | "ANNUAL"
): Date {
  const y = current.getUTCFullYear();
  const m = current.getUTCMonth();
  const day = current.getUTCDate();
  if (frequency === "DAILY") {
    return new Date(Date.UTC(y, m, day + 1, 12, 0, 0));
  }
  if (frequency === "WEEKLY") {
    return new Date(Date.UTC(y, m, day + 7, 12, 0, 0));
  }
  if (frequency === "MONTHLY") {
    return new Date(Date.UTC(y, m + 1, day, 12, 0, 0));
  }
  if (frequency === "QUARTERLY") {
    return new Date(Date.UTC(y, m + 3, day, 12, 0, 0));
  }
  return new Date(Date.UTC(y + 1, m, day, 12, 0, 0));
}

export async function createOrUpdateRecurringSchedule(input: {
  scheduleId?: string;
  nameAr: string;
  nameEn?: string;
  frequency: "DAILY" | "WEEKLY" | "MONTHLY" | "QUARTERLY" | "ANNUAL";
  startDate: Date | string;
  endDate?: Date | string | null;
  autoPost?: boolean;
  autoReverseNext?: boolean;
  lines: JournalLineInput[];
  createdById?: string | null;
  tenantSlug?: string | null;
}) {
  if (!input.nameAr?.trim()) throw new Error("SCHEDULE_NAME_REQUIRED");
  if (!input.lines || input.lines.length < 2) throw new Error("JOURNAL_MIN_TWO_LINES");
  const startDate = parseDateSafe(input.startDate);
  const endDate = input.endDate ? parseDateSafe(input.endDate) : null;
  const tenantSlug = input.tenantSlug || getActiveTenantSlug();
  const linesJson = JSON.stringify(input.lines);

  if (input.scheduleId) {
    const existing = await prisma.recurringJournalSchedule.findUnique({ where: { id: input.scheduleId } });
    if (!existing) throw new Error("RECURRING_SCHEDULE_NOT_FOUND");
    return prisma.recurringJournalSchedule.update({
      where: { id: existing.id },
      data: {
        nameAr: input.nameAr.trim(),
        nameEn: input.nameEn?.trim() || input.nameAr.trim(),
        frequency: input.frequency,
        startDate,
        endDate,
        autoPost: input.autoPost ?? existing.autoPost,
        autoReverseNext: input.autoReverseNext ?? existing.autoReverseNext,
        linesJson,
      },
    });
  }

  const count = await prisma.recurringJournalSchedule.count();
  const scheduleCode = `REC-${startDate.getUTCFullYear()}-${String(count + 1).padStart(3, "0")}-${crypto
    .randomBytes(2)
    .toString("hex")
    .toUpperCase()}`;

  return prisma.recurringJournalSchedule.create({
    data: {
      tenantSlug,
      scheduleCode,
      nameAr: input.nameAr.trim(),
      nameEn: input.nameEn?.trim() || input.nameAr.trim(),
      frequency: input.frequency,
      startDate,
      nextRunDate: startDate,
      endDate,
      status: "ACTIVE",
      autoPost: input.autoPost ?? true,
      autoReverseNext: Boolean(input.autoReverseNext),
      linesJson,
      createdById: input.createdById || null,
    },
  });
}

export async function setRecurringScheduleStatus(input: {
  scheduleId: string;
  status: "ACTIVE" | "PAUSED" | "COMPLETED";
}) {
  const existing = await prisma.recurringJournalSchedule.findUnique({ where: { id: input.scheduleId } });
  if (!existing) throw new Error("RECURRING_SCHEDULE_NOT_FOUND");
  return prisma.recurringJournalSchedule.update({
    where: { id: existing.id },
    data: { status: input.status },
  });
}

export async function runDueRecurringJournals(input: {
  asOfDate?: Date | string;
  scheduleId?: string;
  createdById?: string | null;
}) {
  const asOf = parseDateSafe(input.asOfDate);
  const asOfEnd = new Date(asOf.getTime());
  asOfEnd.setUTCHours(23, 59, 59, 999);

  const schedules = await prisma.recurringJournalSchedule.findMany({
    where: {
      ...(input.scheduleId ? { id: input.scheduleId } : {}),
      status: "ACTIVE",
      nextRunDate: { lte: asOfEnd },
    },
    orderBy: { nextRunDate: "asc" },
  });

  const postedEntries: Array<{ scheduleId: string; scheduleCode: string; entryId: string; entryNumber: string; runDate: string }> = [];
  const skipped: Array<{ scheduleId: string; scheduleCode: string; reason: string }> = [];

  for (const sched of schedules) {
    if (sched.endDate && sched.nextRunDate.getTime() > sched.endDate.getTime()) {
      await prisma.recurringJournalSchedule.update({
        where: { id: sched.id },
        data: { status: "COMPLETED" },
      });
      continue;
    }

    const runDateYmd = sched.nextRunDate.toISOString().slice(0, 10);
    const idempRef = `${sched.scheduleCode}-${runDateYmd}`;
    const lines = JSON.parse(sched.linesJson) as JournalLineInput[];
    const freq = sched.frequency as "DAILY" | "WEEKLY" | "MONTHLY" | "QUARTERLY" | "ANNUAL";
    const nextDate = advanceRecurringRunDate(sched.nextRunDate, freq);
    const reachEnd = sched.endDate && nextDate.getTime() > sched.endDate.getTime();

    // HIGH-06: Atomically claim schedule run & check idempotency inside the transaction
    const je = await prisma.$transaction(async (tx) => {
      const claim = await tx.recurringJournalSchedule.updateMany({
        where: {
          id: sched.id,
          status: "ACTIVE",
          nextRunDate: sched.nextRunDate,
        },
        data: {
          lastRunAt: new Date(),
          nextRunDate: nextDate,
          runCount: { increment: 1 },
          ...(reachEnd ? { status: "COMPLETED" } : {}),
        },
      });
      if (claim.count !== 1) {
        return null;
      }

      const already = await tx.journalEntry.findFirst({
        where: {
          recurringScheduleId: sched.id,
          reference: idempRef,
          isReversed: false,
        },
        select: { id: true, entryNumber: true },
      });
      if (already) {
        return { skipped: true as const };
      }

      const created = await postJournalEntry({
        tx,
        date: sched.nextRunDate,
        reference: idempRef,
        narrationAr: `قيد دوري (${sched.nameAr}) — ${runDateYmd}`,
        narrationEn: `Recurring Journal (${sched.nameEn || sched.nameAr}) — ${runDateYmd}`,
        sourceType: "RECURRING_JOURNAL",
        sourceId: sched.id,
        recurringScheduleId: sched.id,
        autoReverseNextPeriod: sched.autoReverseNext,
        status: sched.autoPost ? "POSTED" : "DRAFT",
        skipApprovalCheck: true,
        createdById: input.createdById || sched.createdById || undefined,
        lines,
      });

      await tx.recurringJournalSchedule.update({
        where: { id: sched.id },
        data: { lastRunEntryId: created.id },
      });
      return created;
    });

    if (!je || "skipped" in je) {
      skipped.push({
        scheduleId: sched.id,
        scheduleCode: sched.scheduleCode,
        reason: je ? "ALREADY_GENERATED" : "CONCURRENT_RUN_CLAIMED",
      });
      continue;
    }

    postedEntries.push({
      scheduleId: sched.id,
      scheduleCode: sched.scheduleCode,
      entryId: je.id,
      entryNumber: je.entryNumber,
      runDate: runDateYmd,
    });
  }

  return { postedCount: postedEntries.length, postedEntries, skipped };
}

export async function executeDueAutoReversingJournals(input: {
  asOfDate?: Date | string;
  createdById?: string | null;
}) {
  const asOf = parseDateSafe(input.asOfDate);
  const asOfEnd = new Date(asOf.getTime());
  asOfEnd.setUTCHours(23, 59, 59, 999);

  const dueEntries = await prisma.journalEntry.findMany({
    where: {
      autoReverseNextPeriod: true,
      autoReverseDate: { lte: asOfEnd },
      autoReversedByEntryId: null,
      isReversed: false,
      status: "POSTED",
      documentStatus: "POSTED",
    },
    orderBy: { autoReverseDate: "asc" },
  });

  const reversed: Array<{ originalId: string; originalNumber: string; reversalId: string; reversalNumber: string; reversalDate: string }> = [];
  const errors: Array<{ originalId: string; originalNumber: string; error: string }> = [];

  for (const je of dueEntries) {
    const revDate = je.autoReverseDate || asOf;
    try {
      // HIGH-06: Atomically serialize auto-reversal per entry & re-check inside transaction
      const rev = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`auto_rev:${je.id}`}))`;
        const freshJe = await tx.journalEntry.findUnique({
          where: { id: je.id },
          select: { id: true, autoReversedByEntryId: true, isReversed: true, status: true, documentStatus: true },
        });
        if (
          !freshJe ||
          freshJe.autoReversedByEntryId !== null ||
          freshJe.isReversed ||
          freshJe.status !== "POSTED" ||
          freshJe.documentStatus !== "POSTED"
        ) {
          return null;
        }
        const reversedEntry = await reverseJournalEntry({
          tx,
          journalEntryId: je.id,
          date: revDate,
          reason: `عكس تلقائي في بداية الفترة التالية (${revDate.toISOString().slice(0, 10)})`,
          skipOriginalPeriodLockCheck: true,
          allowSubledgerReversal: true,
          createdById: input.createdById || je.createdById,
        });
        const markGuard = await tx.journalEntry.updateMany({
          where: { id: je.id, autoReversedByEntryId: null },
          data: { autoReversedByEntryId: reversedEntry.id },
        });
        if (markGuard.count !== 1) {
          throw new Error("CONCURRENT_AUTO_REVERSAL_DETECTED");
        }
        return reversedEntry;
      });
      if (!rev) {
        continue;
      }
      reversed.push({
        originalId: je.id,
        originalNumber: je.entryNumber,
        reversalId: rev.id,
        reversalNumber: rev.entryNumber,
        reversalDate: revDate.toISOString().slice(0, 10),
      });
    } catch (err) {
      errors.push({
        originalId: je.id,
        originalNumber: je.entryNumber,
        error: err instanceof Error ? err.message : "AUTO_REVERSE_FAILED",
      });
    }
  }

  return { reversedCount: reversed.length, reversed, errors };
}

export async function listRecurringAndAutoReverseStatus() {
  const [schedules, pendingAutoReversals] = await Promise.all([
    prisma.recurringJournalSchedule.findMany({ orderBy: { createdAt: "desc" } }),
    prisma.journalEntry.findMany({
      where: {
        autoReverseNextPeriod: true,
        autoReversedByEntryId: null,
        isReversed: false,
        status: "POSTED",
      },
      select: {
        id: true,
        entryNumber: true,
        date: true,
        autoReverseDate: true,
        narrationAr: true,
      },
      orderBy: { autoReverseDate: "asc" },
    }),
  ]);
  return { schedules, pendingAutoReversals };
}
