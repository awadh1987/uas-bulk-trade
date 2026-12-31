"use client";

import { useEffect, useId, useState } from "react";
import { CheckCircle2, DatabaseBackup, Download, Loader2, ShieldCheck } from "lucide-react";
import { safeFetchJson } from "@/lib/apiClient";
import { useProcessing } from "@/components/processing/ProcessingOverlayProvider";
import { consoleBtnGhost, consoleBtnPrimary, consoleCard, isoToLocal } from "./consoleUi";

interface BackupStatus {
  databaseName: string | null;
  isolatedProductionDb: boolean;
  dataDirectory: string;
  snapshotsDirectory: string;
  snapshots: Array<{ fileName: string; sizeBytes: number; createdAt: string; sha256: string }>;
  lastSnapshotAt: string | null;
  retention: number;
  includedEntries: string[];
  excludes: string[];
  dbBackupStatus?: {
    available: boolean;
    latestDumpFile: string | null;
    latestDumpAt: string | null;
    latestDumpBytes: number | null;
    noteAr: string;
    noteEn: string;
  };
}

function fmtBytes(byteCount: number): string {
  if (byteCount < 1024) return `${byteCount} B`;
  if (byteCount < 1024 * 1024) return `${(byteCount / 1024).toFixed(1)} KB`;
  return `${(byteCount / 1024 / 1024).toFixed(1)} MB`;
}

/** Platform `data/` config snapshots (with download + SHA-256 verify) and read-only DB backup status. */
export function BackupsSection({ isAr, onToast }: Readonly<{ isAr: boolean; onToast: (_message: string) => void }>) {
  const uid = useId();
  const processing = useProcessing();
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [verifyingFile, setVerifyingFile] = useState<string | null>(null);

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
    const endOverlay = processing.begin({ ar: "جارٍ إنشاء لقطة الإعدادات…", en: "Creating config snapshot…" });
    const res = await safeFetchJson<{ error?: string; status?: BackupStatus }>("/api/control-panel/backups", {
      method: "POST",
      credentials: "include",
    });
    endOverlay();
    setBusy(false);
    if (res.ok && res.data?.status) {
      setStatus(res.data.status);
      onToast(isAr ? "✅ تم إنشاء لقطة محلية لإعدادات المنصة" : "✅ Local platform config snapshot created");
    } else {
      onToast(res.data?.error || (isAr ? "تعذر إنشاء اللقطة" : "Snapshot failed"));
    }
  }

  async function verifySnapshot(fileName: string) {
    setVerifyingFile(fileName);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        verification?: { ok: boolean; sha256: string; encrypted: boolean; entryCount?: number; error?: string };
        error?: string;
      }>(`/api/control-panel/backups/${encodeURIComponent(fileName)}?action=verify`, {
        cache: "no-store",
        credentials: "include",
      });
      if (!res.ok || !res.data?.verification) {
        onToast(res.data?.error || (isAr ? "فشل فحص اللقطة" : "Verification failed"));
        return;
      }
      const v = res.data.verification;
      onToast(
        v.ok
          ? isAr
            ? `✅ سلامة الأرشيف مؤكدة (${fileName})${v.encrypted ? " — مشفر AES-256" : ` — ${v.entryCount ?? 0} عنصر`}`
            : `✅ Archive verified (${fileName})${v.encrypted ? " — AES-256 encrypted" : ` — ${v.entryCount ?? 0} entries`}`
          : isAr
            ? `❌ تلف بالأرشيف: ${v.error}`
            : `❌ Corrupt archive: ${v.error}`
      );
    } finally {
      setVerifyingFile(null);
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
      <div>
        <h2 id={`${uid}-t`} className="font-black text-base">
          {isAr ? "لقطات إعدادات المنصة (Platform Config Snapshots)" : "Platform Config Snapshots"}
        </h2>
        <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
          {isAr
            ? "هذه الأداة تحفظ لقطات ملفات data/ فقط (ولا تنفّذ pg_dump لقواعد البيانات)."
            : "This tool snapshots platform data/ files only — PostgreSQL database dumps run separately on the server timer."}
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className={`${consoleCard} space-y-2 text-xs`}>
          <div className="flex items-center gap-2 font-black text-sm">
            <ShieldCheck className="w-4 h-4 text-emerald-700" aria-hidden="true" />
            {isAr ? "حالة قواعد البيانات والنسخ المجدول (قراءة فقط)" : "Database & Scheduled Backup Status (Read-Only)"}
          </div>
          <div>
            {isAr ? "قاعدة المنصة:" : "Platform DB:"}{" "}
            <bdi dir="ltr" className="font-mono font-bold">{status.databaseName ?? (isAr ? "غير محدد" : "not detected")}</bdi>
          </div>
          <div className={status.isolatedProductionDb ? "text-emerald-800 dark:text-emerald-300 font-bold" : "text-amber-800 dark:text-amber-300 font-bold"}>
            {status.isolatedProductionDb
              ? isAr ? "✔ قاعدة trading_ye_prod المعزولة" : "✔ Isolated trading_ye_prod database"
              : isAr ? "⚠ ليست قاعدة الإنتاج المتوقعة" : "⚠ Not the expected production database"}
          </div>
          {status.dbBackupStatus && (
            <div className="pt-2 border-t border-slate-200 dark:border-slate-700 space-y-1">
              <div className="text-slate-600 dark:text-slate-300">
                {isAr ? status.dbBackupStatus.noteAr : status.dbBackupStatus.noteEn}
              </div>
              {status.dbBackupStatus.available && status.dbBackupStatus.latestDumpFile && (
                <div className="font-mono text-[11px]">
                  <bdi dir="ltr">{status.dbBackupStatus.latestDumpFile}</bdi> ·{" "}
                  {fmtBytes(status.dbBackupStatus.latestDumpBytes || 0)} ·{" "}
                  <bdi dir="ltr">{isoToLocal(status.dbBackupStatus.latestDumpAt)}</bdi>
                </div>
              )}
            </div>
          )}
        </div>

        <div className={`${consoleCard} space-y-3 text-xs`}>
          <div className="flex items-center gap-2 font-black text-sm">
            <DatabaseBackup className="w-4 h-4 text-emerald-700" aria-hidden="true" />
            {isAr ? "لقطة ملفات data/ المحلية" : "Local data/ Config Snapshot"}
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
              <th scope="col" className="p-2.5 text-start font-black">SHA-256</th>
              <th scope="col" className="p-2.5 text-start font-black">{isAr ? "التاريخ" : "Created"}</th>
              <th scope="col" className="p-2.5 text-start font-black">{isAr ? "إجراءات" : "Actions"}</th>
            </tr>
          </thead>
          <tbody>
            {status.snapshots.map((s) => (
              <tr key={s.fileName} className="border-t border-slate-200 dark:border-slate-800">
                <td className="p-2.5"><bdi dir="ltr" className="font-mono">{s.fileName}</bdi></td>
                <td className="p-2.5"><bdi dir="ltr">{fmtBytes(s.sizeBytes)}</bdi></td>
                <td className="p-2.5"><bdi dir="ltr" className="font-mono text-[10px]" title={s.sha256}>{s.sha256.slice(0, 12)}…</bdi></td>
                <td className="p-2.5"><bdi dir="ltr">{isoToLocal(s.createdAt)}</bdi></td>
                <td className="p-2.5">
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      className={consoleBtnGhost}
                      disabled={verifyingFile !== null}
                      onClick={() => void verifySnapshot(s.fileName)}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{isAr ? "فحص" : "Verify"}</span>
                    </button>
                    <a
                      href={`/api/control-panel/backups/${encodeURIComponent(s.fileName)}`}
                      className={consoleBtnGhost}
                      download={s.fileName}
                    >
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{isAr ? "تحميل" : "Download"}</span>
                    </a>
                  </div>
                </td>
              </tr>
            ))}
            {status.snapshots.length === 0 && (
              <tr><td colSpan={5} className="p-4 text-slate-500">{isAr ? "لا توجد لقطات بعد" : "No snapshots yet"}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
