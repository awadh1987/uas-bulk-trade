"use client";

import { useState } from "react";
import { Package, X } from "lucide-react";

interface ItemThumbnailPreviewProps {
  imageUrl?: string | null;
  alt: string;
  sizeClass?: string;
}

export function ItemThumbnailPreview({
  imageUrl,
  alt,
  sizeClass = "w-14 h-14",
}: ItemThumbnailPreviewProps) {
  const [open, setOpen] = useState(false);

  if (!imageUrl) {
    return (
      <div
        className={`${sizeClass} rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-400 shrink-0`}
        aria-hidden="true"
      >
        <Package className="w-5 h-5" />
      </div>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`عرض صورة ${alt}`}
        className={`${sizeClass} rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shrink-0 hover:ring-2 hover:ring-emerald-500 transition cursor-zoom-in`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={imageUrl} alt={alt} className="w-full h-full object-cover" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={alt}
          onClick={() => setOpen(false)}
          className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-lg w-full rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-3 shadow-2xl space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100 truncate">
                {alt}
              </span>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="إغلاق معاينة الصورة"
                className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={imageUrl}
              alt={alt}
              className="w-full max-h-[70vh] object-contain rounded-xl bg-slate-50 dark:bg-slate-950"
            />
          </div>
        </div>
      )}
    </>
  );
}
