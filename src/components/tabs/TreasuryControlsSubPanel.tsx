"use client";

import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  clearIntentIdempotencyKey,
  getIntentIdempotencyKey,
} from "@/lib/idempotencyClient";
import { useConfirmAction } from "@/components/ui/useConfirmAction";
import type { UasTreasuryAccount } from "@/types/uas";
import { fmtNum } from "@/lib/formulas";

interface BankReconStatementRow {
  id: string;
  statementNumber: string;
  treasuryId: string;
  statementDate: string;
  openingBalance: string | number;
  closingBalance: string | number;
  glBookBalance: string | number;
  depositsInTransitTotal: string | number;
  outstandingChequesTotal: string | number;
  adjustedBankBalance: string | number;
  unreconciledDifference: string | number;
  status: string;
}

interface PdcRow {
  id: string;
  pdcNumber: string;
  direction: string;
  chequeNumber: string;
  bankName: string;
  issueDate: string;
  maturityDate: string;
  amount: string | number;
  currencyCode: string;
  status: string;
}

interface PettyCashFundRow {
  id: string;
  code: string;
  nameAr: string;
  custodianName: string;
  imprestLimit: string | number;
  singleExpenseLimit: string | number;
  currentBalance: string | number;
  currencyCode: string;
}

export function TreasuryControlsSubPanel({
  treasuryAccounts,
  readOnly,
  canManageTreasury,
  onToast,
  onToastAction,
  onRefreshState,
  onRefreshStateAction,
}: {
  treasuryAccounts: UasTreasuryAccount[];
  readOnly?: boolean;
  canManageTreasury?: boolean;
  onToast?: (msg: string) => void;
  onToastAction?: (msg: string) => void;
  onRefreshState?: () => Promise<void>;
  onRefreshStateAction?: () => Promise<void>;
}) {
  const notify = useCallback(
    (msg: string) => (onToastAction ?? onToast)?.(msg),
    [onToastAction, onToast]
  );
  const refreshState = onRefreshStateAction ?? onRefreshState;
  const uid = useId();
  const { confirmAction, confirmDialog } = useConfirmAction("rtl");
  const [activeSubTab, setActiveSubTab] = useState<"RECON" | "PDC" | "PETTY">("RECON");
  const [statements, setStatements] = useState<BankReconStatementRow[]>([]);
  const [pdcs, setPdcs] = useState<PdcRow[]>([]);
  const [pdcAlerts, setPdcAlerts] = useState<PdcRow[]>([]);
  const [funds, setFunds] = useState<PettyCashFundRow[]>([]);
  const [busy, setBusy] = useState(false);
  const intentKeysRef = useRef(new Map<string, string>());

  // Bank recon create form
  const [reconTrId, setReconTrId] = useState(treasuryAccounts[0]?.id || "");
  const [reconDate, setReconDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [reconOpenBal, setReconOpenBal] = useState("0");
  const [reconCloseBal, setReconCloseBal] = useState("0");

  // Petty cash expense/replenish quick form
  const [pcFundName, setPcFundName] = useState("");
  const [pcCustodian, setPcCustodian] = useState("");
  const [pcLimit, setPcLimit] = useState("50000");

  const loadData = useCallback(async () => {
    try {
      const [r1, r2, r3] = await Promise.all([
        fetch("/api/treasury/bank-reconciliation", { cache: "no-store" }),
        fetch("/api/treasury/pdc", { cache: "no-store" }),
        fetch("/api/treasury/petty-cash", { cache: "no-store" }),
      ]);
      if (r1.ok) {
        const j1 = (await r1.json()) as { statements?: BankReconStatementRow[] };
        setStatements(j1.statements || []);
      }
      if (r2.ok) {
        const j2 = (await r2.json()) as { items?: PdcRow[]; maturityAlerts?: PdcRow[] };
        setPdcs(j2.items || []);
        setPdcAlerts(j2.maturityAlerts || []);
      }
      if (r3.ok) {
        const j3 = (await r3.json()) as { funds?: PettyCashFundRow[] };
        setFunds(j3.funds || []);
      }
    } catch {
      // Non-fatal
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadData();
    });
    return () => {
      active = false;
    };
  }, [loadData]);

  async function handleCreateStatement(e: React.FormEvent) {
    e.preventDefault();
    if (!reconTrId || readOnly || !canManageTreasury) return;
    setBusy(true);
    const stmtFp = JSON.stringify({
      a: "CREATE_OR_UPDATE",
      t: reconTrId,
      d: reconDate,
      o: Number(reconOpenBal) || 0,
      c: Number(reconCloseBal) || 0,
    });
    try {
      const res = await fetch("/api/treasury/bank-reconciliation", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-idempotency-key": getIntentIdempotencyKey(intentKeysRef.current, stmtFp, "brec"),
        },
        body: JSON.stringify({
          action: "CREATE_OR_UPDATE",
          treasuryId: reconTrId,
          statementDate: reconDate,
          openingBalance: Number(reconOpenBal) || 0,
          closingBalance: Number(reconCloseBal) || 0,
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        notify(json.error || "تعذر إنشاء كشف المطابقة");
        return;
      }
      clearIntentIdempotencyKey(intentKeysRef.current, stmtFp);
      notify("✅ تم حفظ كشف المطابقة البنكية");
      await loadData();
    } finally {
      setBusy(false);
    }
  }

  async function handleStatementAction(statementId: string, action: "AUTO_MATCH" | "FINALIZE") {
    if (readOnly || !canManageTreasury) return;
    setBusy(true);
    const actFp = `stmt:${action}:${statementId}`;
    try {
      const res = await fetch("/api/treasury/bank-reconciliation", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-idempotency-key": getIntentIdempotencyKey(intentKeysRef.current, actFp, "bsa"),
        },
        body: JSON.stringify({ action, statementId }),
      });
      const json = (await res.json()) as { error?: string; matchedCount?: number };
      if (!res.ok) {
        notify(json.error || "تعذر تنفيذ الإجراء");
        return;
      }
      clearIntentIdempotencyKey(intentKeysRef.current, actFp);
      notify(
        action === "AUTO_MATCH"
          ? `✅ تمت المطابقة الآلية مع قيود الأستاذ (${json.matchedCount || 0} بنود)`
          : "✅ تم اعتماد وإقفال كشف التسوية البنكية"
      );
      await loadData();
    } finally {
      setBusy(false);
    }
  }

  async function handlePdcAction(pdcId: string, action: "CLEAR" | "BOUNCE") {
    if (readOnly || !canManageTreasury) return;
    const confirmed = await confirmAction({
      title: action === "CLEAR" ? "تأكيد تحصيل / صرف الشيك الآجل" : "تأكيد إثبات ارتداد الشيك",
      description:
        action === "CLEAR"
          ? "سيتم ترحيل قيد التحصيل/الصرف وتحديث رصيد الخزينة والبنك."
          : "سيتم إثبات ارتداد الشيك وعكس الأثر المحاسبي المرتبط.",
      confirmLabel: action === "CLEAR" ? "تأكيد التحصيل/الصرف" : "إثبات المرتجع",
      cancelLabel: "إلغاء",
      tone: action === "CLEAR" ? "warning" : "danger",
    });
    if (!confirmed) return;
    setBusy(true);
    const pdcFp = `pdc:${action}:${pdcId}:${reconTrId || treasuryAccounts[0]?.id || ""}`;
    try {
      const res = await fetch("/api/treasury/pdc", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-idempotency-key": getIntentIdempotencyKey(intentKeysRef.current, pdcFp, "pdc"),
        },
        body: JSON.stringify({
          action,
          pdcId,
          treasuryId: reconTrId || treasuryAccounts[0]?.id,
          bounceReason: action === "BOUNCE" ? "إرجاع من البنك" : undefined,
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        notify(json.error || "تعذر تحديث حالة الشيك");
        return;
      }
      clearIntentIdempotencyKey(intentKeysRef.current, pdcFp);
      notify(action === "CLEAR" ? "✅ تم تحصيل/صرف الشيك وترحيل القيد" : "⚠️ تم إثبات ارتداد الشيك وعكس الأثر");
      await loadData();
      if (refreshState) await refreshState();
    } finally {
      setBusy(false);
    }
  }

  async function handleCreatePettyFund(e: React.FormEvent) {
    e.preventDefault();
    if (!pcFundName.trim() || !pcCustodian.trim() || readOnly || !canManageTreasury) return;
    setBusy(true);
    const pcFp = JSON.stringify({
      a: "CREATE_FUND",
      n: pcFundName.trim(),
      c: pcCustodian.trim(),
      l: Number(pcLimit) || 50000,
    });
    try {
      const res = await fetch("/api/treasury/petty-cash", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-idempotency-key": getIntentIdempotencyKey(intentKeysRef.current, pcFp, "pcf"),
        },
        body: JSON.stringify({
          action: "CREATE_FUND",
          nameAr: pcFundName.trim(),
          custodianName: pcCustodian.trim(),
          imprestLimit: Number(pcLimit) || 50000,
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        notify(json.error || "تعذر إنشاء صندوق العهدة");
        return;
      }
      clearIntentIdempotencyKey(intentKeysRef.current, pcFp);
      setPcFundName("");
      setPcCustodian("");
      notify("✅ تم إنشاء صندوق العهدة النثرية");
      await loadData();
      if (onRefreshState) await onRefreshState();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="glass-card rounded-2xl p-4 border border-slate-200/70 dark:border-slate-700/70 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-extrabold">ضوابط البنك والشيكات الآجلة والعهد المستديمة</h3>
          <p className="text-[11px] text-slate-500">
            كشوف التسوية البنكية المحفوظة • سجل الشيكات الآجلة (PDC) • صناديق العهد النثرية
          </p>
        </div>
        <div className="flex items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => setActiveSubTab("RECON")}
            className={`px-3 py-1.5 rounded-xl font-bold ${activeSubTab === "RECON" ? "accent-bg" : "bg-slate-200/60 dark:bg-slate-800"}`}
          >
            كشوف التسوية ({statements.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab("PDC")}
            className={`px-3 py-1.5 rounded-xl font-bold ${activeSubTab === "PDC" ? "accent-bg" : "bg-slate-200/60 dark:bg-slate-800"}`}
          >
            الشيكات الآجلة ({pdcs.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab("PETTY")}
            className={`px-3 py-1.5 rounded-xl font-bold ${activeSubTab === "PETTY" ? "accent-bg" : "bg-slate-200/60 dark:bg-slate-800"}`}
          >
            العهد النثرية ({funds.length})
          </button>
        </div>
      </div>

      {activeSubTab === "RECON" && (
        <div className="space-y-3">
          {!readOnly && canManageTreasury && (
            <form onSubmit={handleCreateStatement} className="grid grid-cols-1 sm:grid-cols-5 gap-2 items-end text-xs">
              <div>
                <label htmlFor={`${uid}-tr`} className="block font-bold mb-1">الحساب البنكي</label>
                <select
                  id={`${uid}-tr`}
                  name="reconTreasuryId"
                  value={reconTrId}
                  onChange={(e) => setReconTrId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5"
                >
                  {treasuryAccounts.map((t) => (
                    <option key={t.id} value={t.id}>{t.nameAr || t.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={`${uid}-dt`} className="block font-bold mb-1">تاريخ الكشف</label>
                <input
                  id={`${uid}-dt`}
                  name="reconStatementDate"
                  type="date"
                  value={reconDate}
                  onChange={(e) => setReconDate(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5"
                />
              </div>
              <div>
                <label htmlFor={`${uid}-ob`} className="block font-bold mb-1">الرصيد الافتتاحي</label>
                <input
                  id={`${uid}-ob`}
                  name="reconOpeningBalance"
                  type="number"
                  step="0.01"
                  value={reconOpenBal}
                  onChange={(e) => setReconOpenBal(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 tabular-nums"
                />
              </div>
              <div>
                <label htmlFor={`${uid}-cb`} className="block font-bold mb-1">رصيد الإغلاق البنكي</label>
                <input
                  id={`${uid}-cb`}
                  name="reconClosingBalance"
                  type="number"
                  step="0.01"
                  value={reconCloseBal}
                  onChange={(e) => setReconCloseBal(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 tabular-nums"
                />
              </div>
              <button
                type="submit"
                disabled={busy || !reconTrId}
                className="px-3 py-2 rounded-xl accent-bg font-bold"
              >
                + فتح كشف تسوية
              </button>
            </form>
          )}
          <div className="space-y-1.5 text-xs">
            {statements.length === 0 ? (
              <div className="text-slate-400 py-2">لا توجد كشوف تسوية بنكية مسجلة بعد</div>
            ) : (
              statements.slice(0, 8).map((s) => (
                <div key={s.id} className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-mono font-bold">{s.statementNumber}</span>{" "}
                    <span className="text-slate-500">({String(s.statementDate).slice(0, 10)})</span>
                    <div className="text-[11px] text-slate-500 tabular-nums">
                      معدّل البنك: {fmtNum(Number(s.adjustedBankBalance))} | الدفتري: {fmtNum(Number(s.glBookBalance))} | الفارق: {fmtNum(Number(s.unreconciledDifference))}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${s.status === "FINALIZED" ? "bg-emerald-500/15 text-emerald-700" : "bg-amber-500/15 text-amber-700"}`}>
                      {s.status}
                    </span>
                    {s.status !== "FINALIZED" && !readOnly && canManageTreasury && (
                      <>
                        <button type="button" disabled={busy} onClick={() => handleStatementAction(s.id, "AUTO_MATCH")} className="px-2 py-1 rounded-lg bg-indigo-500/15 text-indigo-700 font-bold">
                          مطابقة GL
                        </button>
                        <button type="button" disabled={busy} onClick={() => handleStatementAction(s.id, "FINALIZE")} className="px-2 py-1 rounded-lg bg-emerald-500/15 text-emerald-700 font-bold">
                          اعتماد نهائي
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {activeSubTab === "PDC" && (
        <div className="space-y-2 text-xs">
          {pdcAlerts.length > 0 && (
            <div className="p-2 rounded-xl bg-amber-500/10 border border-amber-400/30 text-amber-800 dark:text-amber-300 font-bold">
              ⏰ تنبيه استحقاق شيكات آجلة: يوجد {pdcAlerts.length} شيك يستحق خلال 7 أيام أو متأخر التحصيل.
            </div>
          )}
          {pdcs.length === 0 ? (
            <div className="text-slate-400 py-2">لا توجد شيكات آجلة مسجلة</div>
          ) : (
            pdcs.slice(0, 10).map((p) => (
              <div key={p.id} className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-mono font-bold">{p.pdcNumber}</span> — شيك #{p.chequeNumber} ({p.bankName})
                  <div className="text-[11px] text-slate-500 tabular-nums">
                    {p.direction} | استحقاق: {String(p.maturityDate).slice(0, 10)} | {fmtNum(Number(p.amount))} {p.currencyCode}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="px-2 py-0.5 rounded-full bg-slate-200 dark:bg-slate-800 font-bold text-[10px]">{p.status}</span>
                  {(p.status === "RECEIVED" || p.status === "ISSUED" || p.status === "DEPOSITED") && !readOnly && canManageTreasury && (
                    <>
                      <button type="button" disabled={busy} onClick={() => handlePdcAction(p.id, "CLEAR")} className="px-2 py-1 rounded-lg bg-emerald-500/15 text-emerald-700 font-bold">
                        تحصيل/صرف
                      </button>
                      <button type="button" disabled={busy} onClick={() => handlePdcAction(p.id, "BOUNCE")} className="px-2 py-1 rounded-lg bg-rose-500/15 text-rose-700 font-bold">
                        مرتجع
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {activeSubTab === "PETTY" && (
        <div className="space-y-3 text-xs">
          {!readOnly && canManageTreasury && (
            <form onSubmit={handleCreatePettyFund} className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
              <div>
                <label htmlFor={`${uid}-pcn`} className="block font-bold mb-1">اسم صندوق العهدة</label>
                <input
                  id={`${uid}-pcn`}
                  name="pettyFundName"
                  type="text"
                  required
                  value={pcFundName}
                  onChange={(e) => setPcFundName(e.target.value)}
                  placeholder="عهدة نثرية الفرع الرئيسي"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5"
                />
              </div>
              <div>
                <label htmlFor={`${uid}-pcc`} className="block font-bold mb-1">أمين العهدة</label>
                <input
                  id={`${uid}-pcc`}
                  name="pettyCustodianName"
                  type="text"
                  required
                  value={pcCustodian}
                  onChange={(e) => setPcCustodian(e.target.value)}
                  placeholder="اسم أمين العهدة"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5"
                />
              </div>
              <div>
                <label htmlFor={`${uid}-pcl`} className="block font-bold mb-1">سقف العهدة</label>
                <input
                  id={`${uid}-pcl`}
                  name="pettyImprestLimit"
                  type="number"
                  step="0.01"
                  value={pcLimit}
                  onChange={(e) => setPcLimit(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 tabular-nums"
                />
              </div>
              <button type="submit" disabled={busy} className="px-3 py-2 rounded-xl accent-bg font-bold">
                + إنشاء صندوق عهدة
              </button>
            </form>
          )}
          {funds.length === 0 ? (
            <div className="text-slate-400 py-2">لا توجد صناديق عهد نثرية مسجلة</div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {funds.map((f) => (
                <div key={f.id} className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 flex items-center justify-between">
                  <div>
                    <div className="font-bold">{f.nameAr} ({f.code})</div>
                    <div className="text-[11px] text-slate-500">الأمين: {f.custodianName} | السقف: {fmtNum(Number(f.imprestLimit))} {f.currencyCode}</div>
                  </div>
                  <div className="font-extrabold tabular-nums text-emerald-700 dark:text-emerald-300">
                    {fmtNum(Number(f.currentBalance))} {f.currencyCode}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {confirmDialog}
    </div>
  );
}
