"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, FileText, Globe, ShieldCheck } from "lucide-react";
import type {
  CmsPolicyPageDto,
  CmsPolicyPageSummaryDto,
  PublicMasterSettingsDto,
} from "@/lib/cms/cmsTypes";
import { isSafeActionUrl } from "@/lib/security/safeUrl";

interface PolicyDocumentViewProps {
  policy: CmsPolicyPageDto;
  allPolicies: CmsPolicyPageSummaryDto[];
  settings: PublicMasterSettingsDto;
  initialLang?: "ar" | "en";
}

/**
 * Pure structured JSX legal/policy renderer (zero dangerouslySetInnerHTML).
 * Supports bilingual AR/EN toggle with RTL/LTR direction switching.
 */
export function PolicyDocumentView({
  policy,
  allPolicies,
  settings,
  initialLang = "ar",
}: PolicyDocumentViewProps) {
  const [lang, setLang] = useState<"ar" | "en">(initialLang);
  const isAr = lang === "ar";
  const dir = isAr ? "rtl" : "ltr";

  const platformName = isAr ? settings.platformNameAr : settings.platformNameEn;
  const title = isAr ? policy.titleAr : policy.titleEn;
  const summary = isAr ? policy.summaryAr : policy.summaryEn;
  const footerCopyright = isAr ? settings.footerCopyrightAr : settings.footerCopyrightEn;

  return (
    <div
      dir={dir}
      className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
    >
      <header className="sticky top-0 z-20 border-b border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 backdrop-blur px-4 sm:px-8 py-3.5">
        <div className="max-w-4xl mx-auto flex items-center justify-between gap-3">
          <Link
            href="/"
            className="inline-flex items-center gap-2 text-xs sm:text-sm font-black text-emerald-700 dark:text-emerald-400 hover:underline min-w-0"
          >
            {isAr ? (
              <ArrowRight className="w-4 h-4 shrink-0" />
            ) : (
              <ArrowLeft className="w-4 h-4 shrink-0" />
            )}
            <span className="truncate">{platformName}</span>
          </Link>

          <button
            type="button"
            onClick={() => setLang(isAr ? "en" : "ar")}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition"
          >
            <Globe className="w-3.5 h-3.5" />
            <span>{isAr ? "English" : "العربية"}</span>
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-8 py-8 sm:py-12 space-y-8">
        <section className="rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
              <FileText className="w-3.5 h-3.5" />
              {isAr ? "وثيقة رسمية" : "Official Policy"}
            </span>
            <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
              v{policy.version}
            </span>
            <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
              {isAr ? "تاريخ السريان:" : "Effective:"} {policy.effectiveDate}
            </span>
          </div>

          <h1 className="text-2xl sm:text-3xl font-black leading-tight">{title}</h1>
          {summary && (
            <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed">
              {summary}
            </p>
          )}
        </section>

        <div className="space-y-5">
          {policy.sections.map((block, idx) => {
            const heading = isAr ? block.headingAr : block.headingEn;
            const paragraphs = isAr ? block.paragraphsAr : block.paragraphsEn;
            const bullets = isAr ? block.bulletsAr : block.bulletsEn;
            return (
              <article
                key={`${idx}-${heading}`}
                className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-3"
              >
                {heading && (
                  <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white flex items-center gap-2">
                    <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-xs font-black shrink-0">
                      {idx + 1}
                    </span>
                    <span>{heading}</span>
                  </h2>
                )}
                {paragraphs.map((p, pIdx) => (
                  <p
                    key={pIdx}
                    className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-line"
                  >
                    {p}
                  </p>
                ))}
                {bullets.length > 0 && (
                  <ul className="list-disc list-inside space-y-1.5 text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                    {bullets.map((b, bIdx) => (
                      <li key={bIdx}>{b}</li>
                    ))}
                  </ul>
                )}
              </article>
            );
          })}
        </div>

        {settings.enableSovereigntyBadge && (
          <section className="rounded-2xl border border-emerald-300/70 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-5 flex items-start gap-3">
            <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs sm:text-sm">
              <div className="font-black text-emerald-900 dark:text-emerald-200">
                {isAr ? settings.sovereigntyBadgeTitleAr : settings.sovereigntyBadgeTitleEn}
              </div>
              <p className="text-emerald-800/90 dark:text-emerald-300/90 leading-relaxed">
                {isAr ? settings.sovereigntyBadgeTextAr : settings.sovereigntyBadgeTextEn}
              </p>
            </div>
          </section>
        )}

        {allPolicies.length > 1 && (
          <nav className="pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-2 text-xs font-bold">
            <span className="text-slate-500">
              {isAr ? "سياسات أخرى:" : "Other policies:"}
            </span>
            {allPolicies.map((item) => {
              const href =
                item.slug === "privacy" || item.slug === "terms"
                  ? `/${item.slug}?lang=${lang}`
                  : `/policies/${encodeURIComponent(item.slug)}?lang=${lang}`;
              if (!isSafeActionUrl(href)) return null;
              return (
                <Link
                  key={item.slug}
                  href={href}
                  className={`px-3 py-1.5 rounded-xl border transition ${
                    item.slug === policy.slug
                      ? "bg-emerald-600 text-white border-emerald-600"
                      : "border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                  }`}
                >
                  {isAr ? item.titleAr : item.titleEn}
                </Link>
              );
            })}
          </nav>
        )}
      </main>

      <footer className="border-t border-slate-200 dark:border-slate-800 py-5 px-4 text-center text-xs text-slate-500 dark:text-slate-400">
        {footerCopyright}
        {settings.supportEmail ? ` • ${settings.supportEmail}` : ""}
      </footer>
    </div>
  );
}
