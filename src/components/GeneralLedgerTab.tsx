"use client";

import React, { useId, useCallback, useEffect, useMemo, useState } from "react";
import { CostCenterSelector } from "@/components/CostCenterSelector";
import { FiscalYearClosingModal } from "@/components/FiscalYearClosingModal";
import {
  printUasDocument,
  resolveLetterheadFromProfile,
} from "@/lib/print/uasDocumentPrinter";
import { SaveDraftButton } from "@/components/SaveDraftButton";
import { useFormDraft } from "@/hooks/useFormDraft";
import { BookOpen, CheckCircle2, Paperclip, Pencil, Plus, Printer, RefreshCw, RotateCcw, Search, Trash2, AlertTriangle, X } from "lucide-react";
import { fmtNum } from "@/lib/formulas";
import { UasDateInput } from "@/components/UasDateInput";
import { formatRefreshTimestamp } from "@/lib/uiFormatters";
import type { UasEnterpriseProfile, UasProject, UasUser } from "@/types/uas";
import { SlideOverDrawer } from "@/components/SlideOverDrawer";
import { EmptyState } from "@/components/EmptyState";
import { QuickMasterCreateModal } from "@/components/QuickMasterCreateModal";
import { MultiCurrencyFxPanel } from "@/components/MultiCurrencyFxPanel";

interface AccountOption {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  level: number;
  isPosting: boolean;
  type: string;
}

interface JournalLineRecord {
  id: string;
  accountId: string;
  account: { id: string; code: string; nameAr: string; nameEn: string; type: string };
  debit: number;
  credit: number;
  currency: string;
  exchangeRate: number;
  debitBase: number;
  creditBase: number;
  memo: string | null;
  projectId?: string | null;
  project?: { id: string; code: string; nameAr: string } | null;
  subProjectId?: string | null;
  subProject?: { id: string; code: string; nameAr: string } | null;
}

interface JournalEntryRecord {
  id: string;
  entryNumber: string;
  date: string;
  reference: string | null;
  narrationAr: string;
  status: string;
  isReversed?: boolean;
  reversedByEntryId?: string | null;
  sourceType: string | null;
  projectId?: string | null;
  project?: { id: string; code: string; nameAr: string } | null;
  subProjectId?: string | null;
  subProject?: { id: string; code: string; nameAr: string } | null;
  createdBy: { id: string; name: string; role: string };
  attachments: Array<{ id: string; fileName: string; fileUrl: string }>;
  totalDebitBase: number;
  totalCreditBase: number;
  isBalanced: boolean;
  lines: JournalLineRecord[];
}

interface DraftLine {
  accountId: string;
  debit: string;
  credit: string;
  currency: string;
  memo: string;
  projectId: string;
  subProjectId: string;
}

interface GeneralLedgerTabProps {
  projects: UasProject[];
  currentUser: UasUser;
  enterpriseProfile?: UasEnterpriseProfile | null;
  exchangeRates: Record<string, number>;
  selectedProjectId: string;
  selectedSubProjectId?: string;
  readOnly?: boolean;
  canPost?: boolean;
  canReverse?: boolean;
  canEditDate?: boolean;
  onToast: (msg: string) => void;
}

export function GeneralLedgerTab({
  projects,
  currentUser,
  enterpriseProfile,
  exchangeRates,
  selectedProjectId,
  selectedSubProjectId = "ALL",
  readOnly = false,
  canPost = true,
  canReverse,
  canEditDate = false,
  onToast,
}: GeneralLedgerTabProps) {
  const formUid = useId();
  const [entries, setEntries] = useState<JournalEntryRecord[]>([]);
  const [postingAccounts, setPostingAccounts] = useState<AccountOption[]>([]);
  const [summary, setSummary] = useState({ count: 0, totalDebitBase: 0, totalCreditBase: 0, isLedgerBalanced: true });
  const [loading, setLoading] = useState(true);
  const [showFxPanel, setShowFxPanel] = useState(false);
  const [showYearEndWizard, setShowYearEndWizard] = useState(false);

  const [filterAccountId, setFilterAccountId] = useState("ALL");
  const [filterFrom, setFilterFrom] = useState("");
  const [filterTo, setFilterTo] = useState("");
  const [search, setSearch] = useState("");

  // New / Edit Journal Entry Form
  const [showBuilder, setShowBuilder] = useState(false);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [reference, setReference] = useState("");
  const [narrationAr, setNarrationAr] = useState("");
  const [headerProjectId, setHeaderProjectId] = useState(projects[0]?.id || "");
  const [headerSubProjectId, setHeaderSubProjectId] = useState("");
  const [uploadedAttachments, setUploadedAttachments] = useState<Array<{ fileName: string; fileUrl: string; fileType: string }>>([]);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [costCenterId, setCostCenterId] = useState("");
  const [autoReverseNextPeriod, setAutoReverseNextPeriod] = useState(false);
  const [runningRecurring, setRunningRecurring] = useState(false);
  const [quickCoaOpen, setQuickCoaOpen] = useState(false);
  const [draftLines, setDraftLines] = useState<DraftLine[]>([
    { accountId: "", debit: "10000", credit: "0", currency: "YER", memo: "", projectId: projects[0]?.id || "", subProjectId: "" },
    { accountId: "", debit: "0", credit: "10000", currency: "YER", memo: "", projectId: projects[0]?.id || "", subProjectId: "" },
  ]);
  const [submitting, setSubmitting] = useState(false);

  useFormDraft({
    module: "ACCOUNTING",
    formType: "JOURNAL_VOUCHER",
    getFormState: () => ({ date, reference, narrationAr, headerProjectId, headerSubProjectId, costCenterId, lines: draftLines }),
    setFormState: (st) => {
      if (typeof st.date === "string") setDate(st.date);
      if (typeof st.reference === "string") setReference(st.reference);
      if (typeof st.narrationAr === "string") setNarrationAr(st.narrationAr);
      if (typeof st.costCenterId === "string") setCostCenterId(st.costCenterId);
      if (Array.isArray(st.lines) && st.lines.length >= 2) setDraftLines(st.lines as DraftLine[]);
      setShowBuilder(true);
    },
    actor: { userId: currentUser.id, userDisplay: currentUser.name, userRole: currentUser.role },
    onToast,
  });

  const fetchJournalAndCoa = useCallback(async () => {
    const params = new URLSearchParams();
    if (selectedProjectId && selectedProjectId !== "ALL") params.set("projectId", selectedProjectId);
    if (selectedSubProjectId && selectedSubProjectId !== "ALL") params.set("subProjectId", selectedSubProjectId);
    if (filterAccountId !== "ALL") params.set("accountId", filterAccountId);
    if (filterFrom) params.set("fromDate", filterFrom);
    if (filterTo) params.set("toDate", filterTo);
    if (search.trim()) params.set("search", search.trim());

    const [journalRes, coaRes] = await Promise.all([
      fetch(`/api/accounting/journal?${params.toString()}`, { cache: "no-store" }),
      fetch("/api/accounting/coa", { cache: "no-store" }),
    ]);
    return {
      jData: journalRes.ok
        ? ((await journalRes.json()) as {
          entries: JournalEntryRecord[];
          summary: { count: number; totalDebitBase: number; totalCreditBase: number; isLedgerBalanced: boolean };
        })
        : null,
      cData: coaRes.ok ? ((await coaRes.json()) as { flat: AccountOption[] }) : null,
    };
  }, [selectedProjectId, selectedSubProjectId, filterAccountId, filterFrom, filterTo, search]);

  const applyJournalAndCoa = useCallback(
    (res: {
      jData: {
        entries: JournalEntryRecord[];
        summary: { count: number; totalDebitBase: number; totalCreditBase: number; isLedgerBalanced: boolean };
      } | null;
      cData: { flat: AccountOption[] } | null;
    }) => {
      if (res.jData) {
        setEntries(res.jData.entries || []);
        setSummary(res.jData.summary || { count: 0, totalDebitBase: 0, totalCreditBase: 0, isLedgerBalanced: true });
      }
      if (res.cData) {
        const posting = (res.cData.flat || []).filter((a) => a.isPosting);
        setPostingAccounts(posting);
        setDraftLines((prev) =>
          prev.map((l, idx) =>
            l.accountId
              ? l
              : { ...l, accountId: posting[idx === 0 ? 0 : Math.min(1, posting.length - 1)]?.id || "" }
          )
        );
      }
    },
    []
  );

  const [lastRefreshedAt, setLastRefreshedAt] = useState("");

  const loadData = useCallback(async (manual = false) => {
    setLoading(true);
    try {
      const res = await fetchJournalAndCoa();
      applyJournalAndCoa(res);
      setLastRefreshedAt(new Date().toISOString());
      if (manual) onToast("✅ تم تحديث قيود دفتر اليومية العام");
    } catch {
      onToast("تعذر تحميل قيود دفتر اليومية العام");
    } finally {
      setLoading(false);
    }
  }, [fetchJournalAndCoa, applyJournalAndCoa, onToast]);

  useEffect(() => {
    let active = true;
    fetchJournalAndCoa()
      .then((res) => {
        if (!active) return;
        applyJournalAndCoa(res);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setLoading(false);
        onToast("تعذر تحميل قيود دفتر اليومية العام");
      });
    return () => {
      active = false;
    };
  }, [fetchJournalAndCoa, applyJournalAndCoa, onToast]);

  const totals = useMemo(() => {
    let drBase = 0;
    let crBase = 0;
    for (const l of draftLines) {
      const rate = exchangeRates[l.currency] || 1;
      drBase += (Number(l.debit) || 0) * rate;
      crBase += (Number(l.credit) || 0) * rate;
    }
    const diff = Math.round((drBase - crBase) * 100) / 100;
    return { drBase, crBase, diff, balanced: Math.abs(diff) <= 0.005 && drBase > 0 };
  }, [draftLines, exchangeRates]);

  function openCreateEntry() {
    setEditingEntryId(null);
    setDate(new Date().toISOString().slice(0, 10));
    setReference("");
    setNarrationAr("");
    setHeaderProjectId(projects[0]?.id || "");
    setHeaderSubProjectId("");
    setUploadedAttachments([]);
    setDraftLines([
      {
        accountId: postingAccounts[0]?.id || "",
        debit: "10000",
        credit: "0",
        currency: "YER",
        memo: "",
        projectId: projects[0]?.id || "",
        subProjectId: "",
      },
      {
        accountId: postingAccounts[Math.min(1, postingAccounts.length - 1)]?.id || "",
        debit: "0",
        credit: "10000",
        currency: "YER",
        memo: "",
        projectId: projects[0]?.id || "",
        subProjectId: "",
      },
    ]);
    setShowBuilder(true);
  }

  function openEditEntry(je: JournalEntryRecord) {
    setEditingEntryId(je.id);
    setDate(je.date.slice(0, 10));
    setReference(je.reference || "");
    setNarrationAr(je.narrationAr);
    setHeaderProjectId(je.projectId || je.project?.id || "");
    setHeaderSubProjectId(je.subProjectId || je.subProject?.id || "");
    setUploadedAttachments([]);
    setDraftLines(
      je.lines.map((l) => ({
        accountId: l.accountId,
        debit: String(l.debit || 0),
        credit: String(l.credit || 0),
        currency: l.currency || "YER",
        memo: l.memo || "",
        projectId: l.projectId || l.project?.id || je.projectId || je.project?.id || "",
        subProjectId: l.subProjectId || l.subProject?.id || je.subProjectId || je.subProject?.id || "",
      }))
    );
    setShowBuilder(true);
  }

  async function handleAttachmentUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploadingAttachment(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("scope", "JOURNAL_ENTRY");
      if (editingEntryId) fd.append("ownerId", editingEntryId);
      const res = await fetch("/api/payments/attachments", {
        method: "POST",
        body: fd,
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        attachment?: { id: string; fileName?: string; originalName?: string; mimeType?: string };
      };
      if (!res.ok || !data.attachment?.id) {
        onToast(data.error || "تعذر رفع ملف المرفق");
        return;
      }
      const att = data.attachment;
      setUploadedAttachments((prev) => [
        ...prev,
        {
          fileName: att.originalName || att.fileName || file.name,
          fileUrl: `/api/payments/attachments?id=${encodeURIComponent(att.id)}&scope=JOURNAL_ENTRY`,
          fileType: att.mimeType || file.type || "application/pdf",
        },
      ]);
      onToast(`✅ تم رفع المرفق: ${file.name}`);
    } finally {
      setUploadingAttachment(false);
    }
  }

  async function handlePostJournal(e: React.FormEvent) {
    e.preventDefault();
    if (!totals.balanced) {
      onToast("❌ لا يمكن الترحيل: إجمالي المدين يجب أن يساوي إجمالي الدائن تماماً!");
      return;
    }
    if (!narrationAr.trim()) {
      onToast("يرجى إدخال البيان المحاسبي للقيد");
      return;
    }
    setSubmitting(true);
    try {
      const isEdit = Boolean(editingEntryId);
      const res = await fetch("/api/accounting/journal", {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isEdit ? { id: editingEntryId } : {}),
          date,
          reference: reference.trim() || undefined,
          narrationAr: narrationAr.trim(),
          costCenterId: costCenterId || undefined,
          autoReverseNextPeriod,
          projectId: headerProjectId || (selectedProjectId !== "ALL" ? selectedProjectId : draftLines[0]?.projectId || null),
          subProjectId: headerSubProjectId || (selectedSubProjectId !== "ALL" ? selectedSubProjectId : draftLines[0]?.subProjectId || null),
          actor: {
            userId: currentUser.id,
            userDisplay: `${currentUser.name} (${currentUser.role})`,
            userRole: currentUser.role,
          },
          lines: draftLines.map((l) => ({
            accountId: l.accountId,
            debit: Number(l.debit) || 0,
            credit: Number(l.credit) || 0,
            currency: l.currency,
            exchangeRate: exchangeRates[l.currency] || 1,
            memo: l.memo.trim() || narrationAr.trim(),
            projectId: l.projectId || headerProjectId || null,
            subProjectId: l.subProjectId || headerSubProjectId || null,
          })),
          ...(!isEdit && uploadedAttachments.length > 0
            ? {
              attachments: uploadedAttachments,
            }
            : {}),
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        onToast(data.error || (isEdit ? "تعذر تعديل القيد" : "فشل ترحيل القيد"));
        return;
      }
      onToast(
        isEdit
          ? "✅ تم تعديل القيد المحاسبي وإعادة احتساب الأرصدة وتوثيق التغيير"
          : "✅ تم ترحيل قيد اليومية المزدوج وتحديث الأرصدة بنجاح"
      );
      setEditingEntryId(null);
      setNarrationAr("");
      setReference("");
      setUploadedAttachments([]);
      setCostCenterId("");
      setAutoReverseNextPeriod(false);
      setShowBuilder(false);
      await loadData();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReverse(entryId: string, entryNumber: string) {
    const res = await fetch("/api/accounting/journal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "REVERSE",
        journalEntryId: entryId,
        reason: `عكس القيد ${entryNumber} بناءً على مراجعة المحاسب`,
        actor: {
          userId: currentUser.id,
          userDisplay: `${currentUser.name} (${currentUser.role})`,
          userRole: currentUser.role,
        },
      }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      onToast(data.error || "تعذر عكس القيد");
      return;
    }
    onToast(`✅ تم إنشاء قيد عكسي وإلغاء أثر القيد ${entryNumber} دون مساس بسجل التاريخ`);
    await loadData();
  }

  return (
    <section className="space-y-5">
      {showFxPanel && (
        <MultiCurrencyFxPanel readOnly={readOnly || !canPost} onToast={onToast} />
      )}
      <FiscalYearClosingModal
        open={showYearEndWizard}
        onClose={() => setShowYearEndWizard(false)}
        onCompleted={() => void loadData()}
        onToast={onToast}
        actor={{
          userId: currentUser.id,
          userDisplay: `${currentUser.name} (${currentUser.role})`,
          userRole: currentUser.role,
        }}
      />
      <div className="card-surface rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl accent-bg flex items-center justify-center">
              <BookOpen className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-extrabold">
                دفتر اليومية العام وقيد اليومية المزدوج (General Ledger)
              </h2>
              <p className="text-xs text-slate-500">
                قيود محاسبية غير قابلة للحذف أو التعديل بعد الترحيل — الإلغاء يتم عبر قيود عكسية فقط.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {lastRefreshedAt && (
              <span className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold">
                {formatRefreshTimestamp(lastRefreshedAt)}
              </span>
            )}
            <button
              type="button"
              onClick={() => void loadData(true)}
              disabled={loading}
              className="px-3 py-1.5 rounded-xl text-xs font-bold border border-slate-300 dark:border-slate-700 inline-flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>تحديث</span>
            </button>
            <button
              type="button"
              onClick={() => setShowFxPanel((v) => !v)}
              className={`px-3 py-1.5 rounded-xl text-xs font-extrabold border transition ${showFxPanel
                ? "border-amber-500 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300"
                : "border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
            >
              💱 العملات وإعادة التقييم (FX)
            </button>
            {canPost && !readOnly && (
              <>
                <button
                  type="button"
                  disabled={runningRecurring}
                  onClick={async () => {
                    setRunningRecurring(true);
                    try {
                      const [r1, r2] = await Promise.all([
                        fetch("/api/accounting/recurring-journals", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ action: "RUN_DUE" }),
                        }).then((r) => r.json() as Promise<{ postedCount?: number }>),
                        fetch("/api/accounting/recurring-journals", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ action: "RUN_AUTO_REVERSALS" }),
                        }).then((r) => r.json() as Promise<{ reversedCount?: number }>),
                      ]);
                      onToast(
                        `✅ القيود الدورية والعكسية: تم ترحيل ${r1.postedCount || 0} قيد دوري وعكس ${r2.reversedCount || 0} مستحق`
                      );
                      await loadData();
                    } finally {
                      setRunningRecurring(false);
                    }
                  }}
                  className="px-3 py-1.5 rounded-xl text-xs font-extrabold border border-indigo-400 text-indigo-700 dark:text-indigo-300 bg-indigo-50/40 dark:bg-indigo-950/30 hover:bg-indigo-100/60 transition disabled:opacity-50"
                >
                  🔁 تشغيل القيود الدورية والعكسية
                </button>
                <button
                  type="button"
                  onClick={() => setShowYearEndWizard(true)}
              className="px-3 py-1.5 rounded-xl text-xs font-extrabold border border-amber-500 text-amber-700 dark:text-amber-300 bg-amber-50/50 dark:bg-amber-950/30 hover:bg-amber-100/70 transition"
              >
                🔒 إقفال السنة المالية
              </button>
              </>
            )}
            <button
              type="button"
              onClick={() =>
                void printUasDocument({
                  titleAr: "دفتر اليومية العام والقيود المحاسبية",
                  titleEn: "General Ledger Journal Vouchers",
                  documentNumber: `RPT-JV-${new Date().toISOString().slice(0, 10)}`,
                  currency: "YER",
                  status: "POSTED",
                  format: "A4_LANDSCAPE",
                  letterhead: resolveLetterheadFromProfile(enterpriseProfile),
                  printedBy: currentUser.name,
                  summaryCards: [
                    { labelAr: "عدد القيود", labelEn: "Entries", value: String(summary.count), tone: "neutral" },
                    { labelAr: "إجمالي المدين", labelEn: "Total Debit", value: `${fmtNum(summary.totalDebitBase)} YER`, tone: "emerald" },
                    { labelAr: "إجمالي الدائن", labelEn: "Total Credit", value: `${fmtNum(summary.totalCreditBase)} YER`, tone: "indigo" },
                  ],
                  tables: [
                    {
                      headingAr: "القيود المرحلة",
                      headingEn: "Posted Journal Entries",
                      columns: [
                        { key: "entryNumber", labelAr: "رقم القيد", labelEn: "JV No" },
                        { key: "date", labelAr: "التاريخ", labelEn: "Date" },
                        { key: "narrationAr", labelAr: "البيان", labelEn: "Narration" },
                        { key: "status", labelAr: "الحالة", labelEn: "Status" },
                        { key: "debit", labelAr: "مدين", labelEn: "Debit", numeric: true },
                        { key: "credit", labelAr: "دائن", labelEn: "Credit", numeric: true },
                      ],
                      rows: entries.map((e) => ({
                        entryNumber: e.entryNumber,
                        date: String(e.date).slice(0, 10),
                        narrationAr: e.narrationAr,
                        status: e.isReversed ? "معكوس / REVERSED" : e.status,
                        debit: fmtNum(e.lines.reduce((s, l) => s + Number(l.debitBase || l.debit || 0), 0)),
                        credit: fmtNum(e.lines.reduce((s, l) => s + Number(l.creditBase || l.credit || 0), 0)),
                      })),
                      totalsRow: {
                        entryNumber: "الإجمالي",
                        debit: fmtNum(summary.totalDebitBase),
                        credit: fmtNum(summary.totalCreditBase),
                      },
                    },
                  ],
                })
              }
              className="px-3 py-1.5 rounded-xl text-xs font-extrabold border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
            >
              🖨️ طباعة اليومية PDF
            </button>
            <span
              className={`px-3 py-1.5 rounded-xl text-xs font-extrabold flex items-center gap-1.5 ${summary.isLedgerBalanced
                ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                : "bg-rose-50 text-rose-700 border border-rose-200"
                }`}
            >
              {summary.isLedgerBalanced ? (
                <CheckCircle2 className="w-4 h-4" />
              ) : (
                <AlertTriangle className="w-4 h-4" />
              )}
              <span>
                Σ مدين: {fmtNum(summary.totalDebitBase)} | Σ دائن: {fmtNum(summary.totalCreditBase)}
              </span>
            </span>

            {canPost && !readOnly && (
              <button
                type="button"
                onClick={openCreateEntry}
                className="px-4 py-2 rounded-xl accent-bg text-xs font-extrabold flex items-center gap-1.5"
              >
                <Plus className="w-4 h-4" />
                <span>قيد يومية جديد</span>
              </button>
            )}
          </div>
        </div>

        {/* Interactive Journal Entry Builder in SlideOverDrawer */}
        <SlideOverDrawer
          open={showBuilder && canPost && !readOnly}
          onClose={() => {
            setEditingEntryId(null);
            setShowBuilder(false);
          }}
          title={editingEntryId ? "تعديل قيد يومية محاسبي" : "إنشاء قيد يومية محاسبي جديد"}
          subtitle="القيد المزدوج المتوازن — يجب تساوي إجمالي المدين والدائن بالعملة الأساسية (YER)"
          size="xl"
        >
          <form
            onSubmit={handlePostJournal}
            className="space-y-4 text-xs"
          >
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div>
                <label htmlFor={`${formUid}-f1`} className="block font-semibold mb-1">
                  التاريخ{" "}
                  {editingEntryId && !canEditDate && (
                    <span className="text-[10px] text-amber-600">(مقفل حسب الصلاحية)</span>
                  )}
                </label>
                <UasDateInput id={`${formUid}-f1`} name="uasdateinput_field_1"
                  value={date}
                  onChange={setDate}
                  disabled={Boolean(editingEntryId) && !canEditDate}
                  allowClear={false}
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f2`} className="block font-semibold mb-1">المرجع (Reference)</label>
                <input id={`${formUid}-f2`} name="text_field_2"
                  type="text"
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  placeholder="DOC-2026-..."
                  className="w-full rounded-xl border border-slate-300 bg-white dark:bg-slate-900 px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f3`} className="block font-semibold mb-1">المشروع العام للقيد</label>
                <select id={`${formUid}-f3`} name="select_field_3"
                  value={headerProjectId}
                  onChange={(e) => {
                    const pid = e.target.value;
                    setHeaderProjectId(pid);
                    setHeaderSubProjectId("");
                    setDraftLines((prev) =>
                      prev.map((l) => (!l.projectId ? { ...l, projectId: pid } : l))
                    );
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-white dark:bg-slate-900 px-3 py-2"
                >
                  <option value="">عام / بدون مشروع</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={`${formUid}-f4`} className="block font-semibold mb-1">القطاع الفرعي العام للقيد</label>
                <select id={`${formUid}-f4`} name="select_field_4"
                  value={headerSubProjectId}
                  onChange={(e) => {
                    const spid = e.target.value;
                    setHeaderSubProjectId(spid);
                    setDraftLines((prev) =>
                      prev.map((l) => (!l.subProjectId ? { ...l, subProjectId: spid } : l))
                    );
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-white dark:bg-slate-900 px-3 py-2"
                >
                  <option value="">بدون قطاع فرعي</option>
                  {(projects.find((p) => p.id === headerProjectId)?.subProjects || []).map((sp) => (
                    <option key={sp.id} value={sp.id}>
                      {sp.code ? `${sp.code} • ${sp.nameAr}` : sp.nameAr}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-4">
                <label htmlFor={`${formUid}-f5`} className="block font-semibold mb-1">البيان المحاسبي العام *</label>
                <input id={`${formUid}-f5`} name="text_field_5"
                  type="text"
                  value={narrationAr}
                  onChange={(e) => setNarrationAr(e.target.value)}
                  required
                  placeholder="مثال: تحويل نقدي من الصندوق إلى بنك الكريمي..."
                  className="w-full rounded-xl border border-slate-300 bg-white dark:bg-slate-900 px-3 py-2"
                />
              </div>
            </div>

            <div className="max-w-md">
              <CostCenterSelector id={`${formUid}-f6`} name="costcenterselector_field_6" value={costCenterId} onChange={setCostCenterId} label="مركز التكلفة الافتراضي للقيد / Entry Cost Center" />
            </div>

            <div className="space-y-2 overflow-x-auto">
              <table className="w-full text-right border-collapse min-w-[760px]">
                <thead>
                  <tr className="border-b text-[11px] text-slate-500">
                    <th className="py-2">الحساب (المستوى 5 فقط)</th>
                    <th className="py-2">المشروع</th>
                    <th className="py-2">القطاع الفرعي</th>
                    <th className="py-2">العملة</th>
                    <th className="py-2">مدين (DR)</th>
                    <th className="py-2">دائن (CR)</th>
                    <th className="py-2">ملاحظة السطر</th>
                    <th className="py-2"></th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {draftLines.map((line, idx) => (
                    <tr key={idx}>
                      <td className="py-2 pl-2">
                        <select id={`${formUid}-f7-${idx}`} name={`select_field_7_${idx}`} aria-label="اختيار قيمة"
                          value={line.accountId}
                          onChange={(e) =>
                            setDraftLines((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, accountId: e.target.value } : x))
                            )
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white dark:bg-slate-900 px-2 py-1.5"
                        >
                          {postingAccounts.map((acc) => (
                            <option key={acc.id} value={acc.id}>
                              [{acc.code}] {acc.nameAr} (الجيل {acc.level})
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-2 pl-2">
                        <select id={`${formUid}-f8-${idx}`} name={`select_field_8_${idx}`} aria-label="اختيار قيمة"
                          value={line.projectId}
                          onChange={(e) =>
                            setDraftLines((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, projectId: e.target.value, subProjectId: "" } : x))
                            )
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white dark:bg-slate-900 px-2 py-1.5"
                        >
                          <option value="">عام / بدون مشروع</option>
                          {projects.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-2 pl-2">
                        <select id={`${formUid}-f9-${idx}`} name={`select_field_9_${idx}`} aria-label="اختيار قيمة"
                          value={line.subProjectId || ""}
                          onChange={(e) =>
                            setDraftLines((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, subProjectId: e.target.value } : x))
                            )
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white dark:bg-slate-900 px-2 py-1.5"
                        >
                          <option value="">بدون قطاع</option>
                          {(projects.find((p) => p.id === (line.projectId || headerProjectId))?.subProjects || []).map((sp) => (
                            <option key={sp.id} value={sp.id}>
                              {sp.code ? `${sp.code} • ${sp.nameAr}` : sp.nameAr}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-2 pl-2">
                        <select id={`${formUid}-f10-${idx}`} name={`select_field_10_${idx}`} aria-label="اختيار قيمة"
                          value={line.currency}
                          onChange={(e) =>
                            setDraftLines((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, currency: e.target.value } : x))
                            )
                          }
                          className="rounded-lg border border-slate-300 bg-white dark:bg-slate-900 px-2 py-1.5"
                        >
                          <option value="YER">YER</option>
                          <option value="SAR">SAR</option>
                          <option value="USD">USD</option>
                        </select>
                      </td>
                      <td className="py-2 pl-2">
                        <input id={`${formUid}-f11-${idx}`} name={`number_field_11_${idx}`} aria-label="إدخال قيمة رقمية"
                          type="number"
                          min={0}
                          step="any"
                          value={line.debit}
                          onChange={(e) =>
                            setDraftLines((prev) =>
                              prev.map((x, i) =>
                                i === idx ? { ...x, debit: e.target.value, credit: Number(e.target.value) > 0 ? "0" : x.credit } : x
                              )
                            )
                          }
                          className="w-28 rounded-lg border border-slate-300 bg-white dark:bg-slate-900 px-2 py-1.5 font-mono"
                        />
                      </td>
                      <td className="py-2 pl-2">
                        <input id={`${formUid}-f12-${idx}`} name={`number_field_12_${idx}`} aria-label="إدخال قيمة رقمية"
                          type="number"
                          min={0}
                          step="any"
                          value={line.credit}
                          onChange={(e) =>
                            setDraftLines((prev) =>
                              prev.map((x, i) =>
                                i === idx ? { ...x, credit: e.target.value, debit: Number(e.target.value) > 0 ? "0" : x.debit } : x
                              )
                            )
                          }
                          className="w-28 rounded-lg border border-slate-300 bg-white dark:bg-slate-900 px-2 py-1.5 font-mono"
                        />
                      </td>
                      <td className="py-2 pl-2">
                        <input id={`${formUid}-f13-${idx}`} name={`text_field_13_${idx}`} aria-label="بيان السطر"
                          type="text"
                          value={line.memo}
                          onChange={(e) =>
                            setDraftLines((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, memo: e.target.value } : x))
                            )
                          }
                          placeholder="بيان السطر..."
                          className="w-full rounded-lg border border-slate-300 bg-white dark:bg-slate-900 px-2 py-1.5"
                        />
                      </td>
                      <td className="py-2">
                        {draftLines.length > 2 && (
                          <button
                            type="button"
                            onClick={() => setDraftLines((prev) => prev.filter((_, i) => i !== idx))}
                            className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setDraftLines((prev) => [
                      ...prev,
                      {
                        accountId: postingAccounts[0]?.id || "",
                        debit: "0",
                        credit: "0",
                        currency: "YER",
                        memo: "",
                        projectId: headerProjectId || projects[0]?.id || "",
                        subProjectId: headerSubProjectId || "",
                      },
                    ])
                  }
                  className="px-3 py-1.5 rounded-xl border border-slate-300 font-bold"
                >
                  + إضافة سطر
                </button>
                <button
                  type="button"
                  onClick={() => setQuickCoaOpen(true)}
                  className="px-3 py-1.5 rounded-xl border border-dashed border-emerald-500 text-emerald-700 dark:text-emerald-300 font-bold hover:bg-emerald-50 dark:hover:bg-emerald-950/30 transition flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>+ حساب جديد بالدليل</span>
                </button>
                <label className="px-3 py-1.5 rounded-xl border border-slate-300 bg-white dark:bg-slate-900 font-bold cursor-pointer inline-flex items-center gap-1.5 hover:bg-slate-50">
                  <Paperclip className="w-3.5 h-3.5" />
                  <span>{uploadingAttachment ? "جاري الرفع..." : "إرفاق مستند (PDF/صورة)"}</span>
                  <input
                    id={`${formUid}-f14`}
                    name="attachment_file"
                    type="file"
                    accept=".pdf,image/png,image/jpeg,image/webp"
                    disabled={uploadingAttachment}
                    onChange={(e) => void handleAttachmentUpload(e)}
                    className="hidden"
                  />
                </label>
                {uploadedAttachments.map((att, aIdx) => (
                  <span key={`${att.fileUrl}-${aIdx}`} className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-bold">
                    <span>{att.fileName}</span>
                    <button
                      type="button"
                      onClick={() => setUploadedAttachments((prev) => prev.filter((_, i) => i !== aIdx))}
                      className="text-rose-600 hover:text-rose-800"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>

              <div className="flex items-center gap-4">
                <div className={`font-extrabold ${totals.balanced ? "text-emerald-600" : "text-rose-600"}`}>
                  مدين: {fmtNum(totals.drBase)} | دائن: {fmtNum(totals.crBase)} | الفرق: {fmtNum(totals.diff)} YER
                </div>
                <label htmlFor={`${formUid}-autorev`} className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-300 bg-white dark:bg-slate-900 font-bold cursor-pointer">
                  <input
                    id={`${formUid}-autorev`}
                    name="autoReverseNextPeriod"
                    type="checkbox"
                    checked={autoReverseNextPeriod}
                    onChange={(e) => setAutoReverseNextPeriod(e.target.checked)}
                    className="rounded"
                  />
                  <span>عكس تلقائي بداية الفترة التالية</span>
                </label>
                <SaveDraftButton
                  module="ACCOUNTING"
                  formType="JOURNAL_VOUCHER"
                  entityId={editingEntryId}
                  getTitleAr={() => narrationAr.trim() || `مسودة قيد يومية (${date})`}
                  getPayload={() => ({
                    date,
                    reference,
                    narrationAr,
                    projectId: headerProjectId || null,
                    subProjectId: headerSubProjectId || null,
                    costCenterId: costCenterId || null,
                    lines: draftLines.map((l) => ({
                      accountId: l.accountId,
                      debit: Number(l.debit) || 0,
                      credit: Number(l.credit) || 0,
                      currency: l.currency,
                      memo: l.memo,
                    })),
                  })}
                  getTotalAmount={() => totals.drBase || null}
                  actor={{ userId: currentUser.id, userDisplay: currentUser.name, userRole: currentUser.role }}
                  onToast={onToast}
                />
                <button
                  type="submit"
                  disabled={!totals.balanced || submitting}
                  className="px-5 py-2 rounded-xl accent-bg font-extrabold disabled:opacity-40"
                >
                  {submitting
                    ? "جاري الحفظ..."
                    : editingEntryId
                      ? "حفظ تعديلات القيد"
                      : "ترحيل القيد (Post)"}
                </button>
              </div>
            </div>
          </form>
        </SlideOverDrawer>

        <QuickMasterCreateModal
          open={quickCoaOpen}
          mode="coa"
          currentUser={currentUser}
          onClose={() => setQuickCoaOpen(false)}
          onCreatedCoa={(acc) => {
            setPostingAccounts((prev) => [
              ...prev,
              {
                id: acc.id,
                code: acc.code,
                nameAr: acc.nameAr,
                nameEn: acc.nameEn,
                level: acc.level,
                type: acc.type,
                isPosting: acc.isPosting,
              },
            ]);
            setDraftLines((prev) => {
              const emptyIdx = prev.findIndex((l) => !l.accountId);
              if (emptyIdx >= 0) {
                const next = [...prev];
                next[emptyIdx] = { ...next[emptyIdx], accountId: acc.id };
                return next;
              }
              return prev;
            });
            void loadData();
            onToast(`✅ تم إنشاء الحساب [${acc.code}] ${acc.nameAr}`);
          }}
          onToast={onToast}
        />

        {/* Filter Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
            <input id={`${formUid}-f15`} name="input_field_15" aria-label="بحث برقم القيد، المرجع، البيان"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="بحث برقم القيد، المرجع، البيان..."
              className="w-full rounded-xl border border-slate-300 bg-transparent pr-8 pl-3 py-2"
            />
          </div>
          <select id={`${formUid}-f16`} name="select_field_16" aria-label="اختيار قيمة"
            value={filterAccountId}
            onChange={(e) => setFilterAccountId(e.target.value)}
            className="rounded-xl border border-slate-300 bg-transparent px-3 py-2"
          >
            <option value="ALL">جميع حسابات الترحيل (الجيل 5 والجيل 6)</option>
            {postingAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                [{a.code}] {a.nameAr} (الجيل {a.level})
              </option>
            ))}
          </select>
          <UasDateInput id={`${formUid}-f17`} name="uasdateinput_field_17"
            value={filterFrom}
            onChange={setFilterFrom}
            placeholder="من: يوم / شهر / سنة"
            ariaLabel="من تاريخ"
          />
          <UasDateInput id={`${formUid}-f18`} name="uasdateinput_field_18"
            value={filterTo}
            onChange={setFilterTo}
            placeholder="إلى: يوم / شهر / سنة"
            ariaLabel="إلى تاريخ"
          />
        </div>

        {/* Entries List */}
        {loading ? (
          <div className="py-10 text-center text-xs text-slate-500">جاري تحميل القيود...</div>
        ) : entries.length === 0 ? (
          <EmptyState
            title="لا توجد قيود يومية مطابقة"
            description="لم يتم العثور على قيود يومية في دفتر الأستاذ العام وفق الفلاتر المحددة."
            actionLabel={canPost && !readOnly ? "إنشاء قيد يومية جديد" : undefined}
            onAction={canPost && !readOnly ? () => setShowBuilder(true) : undefined}
          />
        ) : (
          <div className="space-y-3">
            {entries.map((je) => (
              <div
                key={je.id}
                className={`rounded-2xl border p-4 space-y-2.5 text-xs ${je.status === "VOIDED" || Boolean((je as { isReversed?: boolean }).isReversed)
                  ? "border-rose-200 bg-rose-50/30 opacity-75"
                  : "border-slate-200 dark:border-slate-700"
                  }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-extrabold px-2.5 py-1 rounded-lg accent-badge">
                      {je.entryNumber}
                    </span>
                    <span className="text-slate-500 font-mono">{je.date.slice(0, 10)}</span>
                    {je.reference && (
                      <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[11px]">
                        Ref: {je.reference}
                      </span>
                    )}
                    {je.project && (
                      <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[11px]">
                        {je.project.nameAr}
                      </span>
                    )}
                    {je.subProject && (
                      <span className="px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 font-mono text-[11px]">
                        {je.subProject.code ? `${je.subProject.code} • ${je.subProject.nameAr}` : je.subProject.nameAr}
                      </span>
                    )}
                    <span className="font-bold text-sm">{je.narrationAr}</span>
                  </div>

                  <div className="flex items-center gap-2">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${Boolean(je.isReversed) || je.status === "VOIDED"
                        ? "bg-rose-100 text-rose-800"
                        : je.status === "POSTED"
                          ? "bg-emerald-100 text-emerald-800"
                          : je.status === "PENDING_APPROVAL"
                            ? "bg-amber-100 text-amber-800"
                            : "bg-slate-100 text-slate-700"
                        }`}
                    >
                      {Boolean(je.isReversed)
                        ? "معكوس / REVERSED"
                        : je.status === "PENDING_APPROVAL"
                          ? "بانتظار الاعتماد (PENDING_APPROVAL)"
                          : je.status === "DRAFT"
                            ? "مسودة (DRAFT)"
                            : je.status}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void printUasDocument({
                          titleAr: `قيد يومية رقم ${je.entryNumber}`,
                          titleEn: `Journal Voucher ${je.entryNumber}`,
                          documentNumber: je.entryNumber,
                          documentDate: String(je.date).slice(0, 10),
                          currency: "YER",
                          status: je.isReversed
                            ? "VOID"
                            : je.status === "PENDING_APPROVAL"
                              ? "PENDING_APPROVAL"
                              : je.status === "DRAFT"
                                ? "DRAFT"
                                : "POSTED",
                          format: "A4_PORTRAIT",
                          letterhead: resolveLetterheadFromProfile(enterpriseProfile),
                          printedBy: currentUser.name,
                          metadata: [
                            { labelAr: "البيان", labelEn: "Narration", value: je.narrationAr },
                            ...(je.isReversed
                              ? [{ labelAr: "حالة العكس", labelEn: "Reversal State", value: `معكوس / REVERSED (${je.reversedByEntryId || ""})` }]
                              : []),
                          ],
                          tables: [
                            {
                              headingAr: "تفاصيل القيد المزدوج",
                              headingEn: "Double-Entry Lines",
                              columns: [
                                { key: "code", labelAr: "الحساب", labelEn: "Account" },
                                { key: "memo", labelAr: "البيان", labelEn: "Memo" },
                                { key: "debit", labelAr: "مدين", labelEn: "Debit", numeric: true },
                                { key: "credit", labelAr: "دائن", labelEn: "Credit", numeric: true },
                              ],
                              rows: je.lines.map((l) => ({
                                code: `${l.account.code} • ${l.account.nameAr}`,
                                memo: l.memo || "—",
                                debit: fmtNum(l.debitBase),
                                credit: fmtNum(l.creditBase),
                              })),
                              totalsRow: {
                                code: "الإجمالي",
                                debit: fmtNum(je.totalDebitBase),
                                credit: fmtNum(je.totalCreditBase),
                              },
                            },
                          ],
                        })
                      }
                      className="px-2 py-1 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 font-bold flex items-center gap-1"
                      title="طباعة القيد PDF"
                    >
                      <Printer className="w-3 h-3" />
                      <span>PDF</span>
                    </button>
                    {je.status === "DRAFT" && !Boolean(je.isReversed) && canPost && !readOnly && (
                      <button
                        type="button"
                        onClick={() => openEditEntry(je)}
                        className="px-2.5 py-1 rounded-lg border border-indigo-300 text-indigo-700 hover:bg-indigo-50 font-bold flex items-center gap-1"
                        title="تعديل بيانات وأسطر المسودة"
                      >
                        <Pencil className="w-3 h-3" />
                        <span>تعديل</span>
                      </button>
                    )}
                    {je.status === "POSTED" && !Boolean(je.isReversed) && (canReverse ?? canPost) && !readOnly && (
                      <button
                        type="button"
                        onClick={() => handleReverse(je.id, je.entryNumber)}
                        className="px-2.5 py-1 rounded-lg border border-rose-300 text-rose-700 hover:bg-rose-50 font-bold flex items-center gap-1"
                        title="عكس القيد المحاسبي"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>قيد عكسي</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-right border-collapse">
                    <thead>
                      <tr className="border-b text-[11px] text-slate-400">
                        <th className="py-1">رقم الحساب</th>
                        <th className="py-1">اسم الحساب</th>
                        <th className="py-1">المشروع</th>
                        <th className="py-1">البيان</th>
                        <th className="py-1">مدين (YER)</th>
                        <th className="py-1">دائن (YER)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {je.lines.map((line) => (
                        <tr key={line.id}>
                          <td className="py-1.5 font-mono font-bold">{line.account.code}</td>
                          <td className="py-1.5 font-semibold">{line.account.nameAr}</td>
                          <td className="py-1.5 text-slate-500">
                            <div>{line.project?.nameAr || "—"}</div>
                            {line.subProject && (
                              <span className="inline-block mt-0.5 text-[10px] font-mono px-1.5 py-0.2 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                                {line.subProject.code ? `${line.subProject.code} • ${line.subProject.nameAr}` : line.subProject.nameAr}
                              </span>
                            )}
                          </td>
                          <td className="py-1.5 text-slate-500">{line.memo || "—"}</td>
                          <td className="py-1.5 font-mono font-bold text-emerald-700">
                            {line.debitBase > 0 ? fmtNum(line.debitBase) : "—"}
                          </td>
                          <td className="py-1.5 font-mono font-bold text-indigo-700">
                            {line.creditBase > 0 ? fmtNum(line.creditBase) : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

