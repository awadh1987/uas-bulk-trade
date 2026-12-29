import Link from "next/link";

export default function NotFound() {
  return (
    <main
      dir="rtl"
      className="min-h-screen flex items-center justify-center bg-slate-50 px-6 py-12 text-slate-900"
    >
      <div className="max-w-md w-full rounded-2xl border border-slate-200 bg-white p-8 shadow-sm text-center space-y-4">
        <p className="text-5xl font-extrabold text-emerald-600">404</p>
        <h1 className="text-xl font-bold text-slate-900">الصفحة غير موجودة</h1>
        <p className="text-sm text-slate-600">
          لم نتمكن من العثور على الصفحة المطلوبة. / The requested page could not be found.
        </p>
        <div className="pt-2">
          <Link
            href="/"
            className="inline-block rounded-lg bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            العودة للرئيسية / Home
          </Link>
        </div>
      </div>
    </main>
  );
}
