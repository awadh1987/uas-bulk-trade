"use client";

import { useEffect, useId, useState } from "react";
import { DatabaseBackup, Loader2, ShieldCheck } from "lucide-react";
import { safeFetchJson } from "@/lib/apiClient";
import { useProcessing } from "@/components/processing/ProcessingOverlayProvider";
import { consoleBtnPrimary, consoleCard, isoToLocal } from "./consoleUi";

interface BackupStatus {
  databaseName: string | null;
  isolatedProductionDb: boolean;
  dataDirectory: string;
  snapshotsDirectory: string;
  snapshots: Array<{ fileName: string; sizeBytes: number; createdAt: string }>;
  lastSnapshotAt: string | null;
  retention: number;
  includedEntries: string[];
  excludes: string[];
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Isolated `trading_ye_prod` / `data/` backup status and a safe local snapshot trigger. */
export function BackupsSection({ isAr, onToast }: { isAr: boolean; onToast: (m: string) => void }) {
  const uid = useId();
  const processing = useProcessing();
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void safeFetchJson<{ status?: BackupStatus }>("/api/control-panel/backups", { cache: "no-store", credentials: "include" }).then((res) => {
      if (!cancelled && res.ok && res.data?.status) setStatus(res.data.status);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  async function createSnapshot() {
    setBusy(true);
    const endOverlay = processing.begin({ ar: "جارٍ إنشاء اللقطة الاحتياطية…", en: "Creating backup snapshot…" });
    const res = await safeFetchJson<{ error?: string; status?: BackupStatus }>("/api/control-panel/backups", {
      method: "POST",
      credentials: "include",
    });
    endOverlay();
    setBusy(false);
    if (res.ok && res.data?.status) {
      setStatus(res.data.status);
      onToast(isAr ? "✅ تم إنشاء لقطة محلية لبيانات المنصة" : "✅ Local platform snapshot created");
    } else {
      onToast(res.data?.error || (isAr ? "تعذر إنشاء اللقطة" : "Snapshot failed"));
    }
  }

  if (!status) {
    return (
      <div className="p-6 flex items-center gap-2 text-xs" role="status">
        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
        {isAr ? "جارٍ التحميل…" : "Loading…"}
      </div>
    );
  }

  return (
    <section aria-labelledby={`${uid}-t`} className="space-y-4" data-testid="console-backups-section">
      <h2 id={`${uid}-t`} className="font-black text-base">{isAr ? "النسخ الاحتياطي والاستعادة" : "Backups & recovery"}</h2>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className={`${consoleCard} space-y-2 text-xs`}>
          <div className="flex items-center gap-2 font-black text-sm">
            <ShieldCheck className="w-4 h-4 text-emerald-700" aria-hidden="true" />
            {isAr ? "قاعدة البيانات المعزولة" : "Isolated database"}
          </div>
          <div>
            {isAr ? "الاسم:" : "Name:"} <bdi dir="ltr" className="font-mono font-bold">{status.databaseName ?? (isAr ? "غير محدد" : "not detected")}</bdi>
          </div>
          <div className={status.isolatedProductionDb ? "text-emerald-800 dark:text-emerald-300 font-bold" : "text-amber-800 dark:text-amber-300 font-bold"}>
            {status.isolatedProductionDb
              ? isAr ? "✔ قاعدة trading_ye_prod المعزولة" : "✔ Isolated trading_ye_prod database"
              : isAr ? "⚠ ليست قاعدة الإنتاج المتوقعة" : "⚠ Not the expected production database"}
          </div>
          <p className="text-slate-600 dark:text-slate-300">
            {isAr
              ? "لا تُعرض بيانات الاتصال. نسخ قواعد بيانات المنشآت تتم من داخل كل منشأة."
              : "Connection details are never shown. Per-tenant database backups are taken from inside each workspace."}
          </p>
        </div>

        <div className={`${consoleCard} space-y-3 text-xs`}>
          <div className="flex items-center gap-2 font-black text-sm">
            <DatabaseBackup className="w-4 h-4 text-emerald-700" aria-hidden="true" />
            {isAr ? "لقطة بيانات المنصة المحلية" : "Local platform data snapshot"}
          </div>
          <div>
            {isAr ? "آخر لقطة:" : "Last snapshot:"} <bdi dir="ltr">{isoToLocal(status.lastSnapshotAt)}</bdi>
          </div>
          <div>
            {isAr ? "تشمل:" : "Includes:"} <bdi dir="ltr" className="font-mono">{status.includedEntries.join(", ") || "—"}</bdi>
          </div>
          <div className="text-slate-600 dark:text-slate-300">
            {isAr ? "تستثني:" : "Excludes:"} <bdi dir="ltr">{status.excludes.join(", ")}</bdi>
          </div>
          <div className="text-slate-600 dark:text-slate-300">
            {isAr ? "الاحتفاظ بآخر" : "Keeps last"} <bdi>{status.retention}</bdi> {isAr ? "لقطات في" : "snapshots in"}{" "}
            <bdi dir="ltr" className="font-mono">{status.snapshotsDirectory}</bdi>
          </div>
          <button type="button" className={consoleBtnPrimary} disabled={busy} onClick={() => void createSnapshot()} aria-label={isAr ? "إنشاء لقطة محلية الآن" : "Create local snapshot now"}>
            {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            {isAr ? "إنشاء لقطة الآن" : "Create snapshot now"}
          </button>
        </div>
      </div>

      <div className={`${consoleCard} overflow-x-auto p-0`}>
        <table className="w-full text-xs">
          <thead className="bg-slate-100 dark:bg-slate-800">
            <tr>
              <th scope="col" className="p-2.5 text-start font-black">{isAr ? "الملف" : "File"}</th>
              <th scope="col" className="p-2.5 text-start font-black">{isAr ? "الحجم" : "Size"}</th>
              <th scope="col" className="p-2.5 text-start font-black">{isAr ? "التاريخ" : "Created"}</th>
            </tr>
          </thead>
          <tbody>
            {status.snapshots.map((s) => (
              <tr key={s.fileName} className="border-t border-slate-200 dark:border-slate-800">
                <td className="p-2.5"><bdi dir="ltr" className="font-mono">{s.fileName}</bdi></td>
                <td className="p-2.5"><bdi dir="ltr">{fmtBytes(s.sizeBytes)}</bdi></td>
                <td className="p-2.5"><bdi dir="ltr">{isoToLocal(s.createdAt)}</bdi></td>
              </tr>
            ))}
            {status.snapshots.length === 0 && (
              <tr><td colSpan={3} className="p-4 text-slate-500">{isAr ? "لا توجد لقطات بعد" : "No snapshots yet"}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
