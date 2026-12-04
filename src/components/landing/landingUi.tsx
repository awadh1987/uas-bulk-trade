"use client";

import React, { useState } from "react";
import { Check, Copy } from "lucide-react";

export type CurrencyCode = "YER" | "USD" | "SAR";
export const CURRENCIES: CurrencyCode[] = ["USD", "SAR", "YER"];

export const CURRENCY_LABEL: Record<CurrencyCode, { ar: string; en: string }> = {
  YER: { ar: "ريال يمني", en: "Yemeni rial" },
  USD: { ar: "دولار أمريكي", en: "US dollar" },
  SAR: { ar: "ريال سعودي", en: "Saudi riyal" },
};

export function formatMoney(amount: number, currency: CurrencyCode): string {
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: currency === "YER" ? 0 : 2,
    maximumFractionDigits: currency === "YER" ? 0 : 2,
  }).format(amount);
}

/** Isolates numbers, currencies, URLs and references so they keep LTR order inside RTL text. */
export function Bdi({
  children,
  className = "",
  mono = false,
}: {
  children: React.ReactNode;
  className?: string;
  mono?: boolean;
}) {
  return (
    <bdi dir="ltr" className={`${mono ? "font-mono " : ""}${className}`.trim()}>
      {children}
    </bdi>
  );
}

/** One-click copy button with accessible label and transient confirmation. */
export function CopyButton({
  value,
  label,
  copiedLabel,
}: {
  value: string;
  label: string;
  copiedLabel: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        } catch {
          setCopied(false);
        }
      }}
      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-[11px] font-bold min-h-9 text-slate-800 dark:text-slate-100 hover:border-emerald-600"
    >
      {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
      <span aria-live="polite">{copied ? copiedLabel : label}</span>
    </button>
  );
}
