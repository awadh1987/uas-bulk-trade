"use client";

import Link from "next/link";
import { useEffect } from "react";

export default function GlobalRouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[AppErrorBoundary]", error.message);
  }, [error]);

  return (
    <main
      role="alert"
      dir="rtl"
      className="min-h-screen flex items-center justify-center bg-slate-50 px-6 py-12 text-slate-900"
    >
      <div className="max-w-md w-full rounded-2xl border border-slate-200 bg-white p-8 shadow-sm text-center space-y-4">
        <h1 className="text-xl font-bold text-slate-900">حدث خطأ غير متوقع</h1>
        <p className="text-sm text-slate-600">
          تعذر تحميل هذه الصفحة مؤقتاً. يمكنك إعادة المحاولة أو العودة إلى الصفحة الرئيسية.
        </p>
        {error.digest ? (
          <p className="text-xs font-mono text-slate-400">Ref: {error.digest}</p>
        ) : null}
        <div className="flex items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => reset()}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            إعادة المحاولة / Retry
          </button>
          <Link
            href="/"
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100"
          >
            الرئيسية
          </Link>
        </div>
      </div>
    </main>
  );
}
