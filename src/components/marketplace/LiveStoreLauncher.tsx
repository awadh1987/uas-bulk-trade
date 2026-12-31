"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  MessageCircle,
  Store,
} from "lucide-react";
import { extractCloudRootDomainFromOriginOrHost } from "@/lib/serverConnection";
import {
  buildTenantMarketplaceUrl,
  extractSubdomainSlugFromHost,
} from "@/lib/tenant/tenantSlug";

const noopSubscribe = () => () => {};

export interface LiveStoreLauncherProps {
  tenantSlug?: string | null;
  storeNameAr?: string | null;
  storeNameEn?: string | null;
  isAr?: boolean;
  compact?: boolean;
  testId?: string;
  onToast?: (msg: string) => void;
}

export function LiveStoreLauncher({
  tenantSlug,
  storeNameAr,
  storeNameEn,
  isAr = true,
  compact = false,
  testId = "live-store-launcher-btn",
  onToast,
}: LiveStoreLauncherProps) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [popAlign, setPopAlign] = useState<"left" | "right">(isAr ? "left" : "right");
  const [fetchedSlug, setFetchedSlug] = useState<string | null>(null);
  const [fetchedNameAr, setFetchedNameAr] = useState<string | null>(null);
  const [fetchedNameEn, setFetchedNameEn] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const isHydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);

  const normalizedPropSlug = useMemo(() => {
    const clean = String(tenantSlug || "").trim().toLowerCase();
    return clean && clean !== "default" ? clean : null;
  }, [tenantSlug]);

  const hostSlug = useMemo(() => {
    if (!isHydrated || typeof window === "undefined") return null;
    return extractSubdomainSlugFromHost(window.location.host);
  }, [isHydrated]);

  useEffect(() => {
    if (!isHydrated || normalizedPropSlug || hostSlug) return;
    let active = true;
    fetch("/api/public/tenant", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          d: {
            isTenantWorkspace?: boolean;
            tenantSlug?: string | null;
            profile?: { legalNameAr?: string; legalNameEn?: string } | null;
          } | null
        ) => {
          if (!active || !d?.isTenantWorkspace || !d.tenantSlug) return;
          const s = d.tenantSlug.trim().toLowerCase();
          if (s && s !== "default") {
            setFetchedSlug(s);
            if (d.profile?.legalNameAr) setFetchedNameAr(d.profile.legalNameAr);
            if (d.profile?.legalNameEn) setFetchedNameEn(d.profile.legalNameEn);
          }
        }
      )
      .catch(() => null);
    return () => {
      active = false;
    };
  }, [hostSlug, isHydrated, normalizedPropSlug]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  const effectiveSlug = normalizedPropSlug || hostSlug || fetchedSlug;
  const effectiveNameAr = storeNameAr || fetchedNameAr || (effectiveSlug ? effectiveSlug : "المتجر الإلكتروني");
  const effectiveNameEn = storeNameEn || fetchedNameEn || (effectiveSlug ? effectiveSlug : "Live Store");

  const { previewUrl, shareUrl, displayLabel } = useMemo(() => {
    const rootDomain =
      isHydrated && typeof window !== "undefined"
        ? extractCloudRootDomainFromOriginOrHost(window.location.hostname) || "trading-ye.online"
        : "trading-ye.online";
    const isLocal =
      isHydrated &&
      typeof window !== "undefined" &&
      (window.location.hostname === "localhost" ||
        window.location.hostname === "127.0.0.1" ||
        /^\d{1,3}(?:\.\d{1,3}){3}$/.test(window.location.hostname));

    const slugForUrl = effectiveSlug || "default";
    const prodUrl = buildTenantMarketplaceUrl(slugForUrl, rootDomain, {
      isLocalHost: false,
    });
    const localHref = buildTenantMarketplaceUrl(slugForUrl, rootDomain, {
      isLocalHost: true,
    });
    const origin =
      isHydrated && typeof window !== "undefined" ? window.location.origin : `https://${rootDomain}`;

    return {
      previewUrl: isLocal ? localHref : prodUrl,
      shareUrl: isLocal ? `${origin}${localHref}` : prodUrl,
      displayLabel: effectiveSlug
        ? `market-${effectiveSlug}.${rootDomain}`
        : `market.${rootDomain}`,
    };
  }, [effectiveSlug, isHydrated]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      onToast?.(
        isAr
          ? `تم نسخ رابط المتجر: ${shareUrl}`
          : `Store link copied: ${shareUrl}`
      );
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      onToast?.(shareUrl);
    }
  };

  const whatsappShareUrl = `https://wa.me/?text=${encodeURIComponent(
    isAr
      ? `تصفح أصناف وعروض متجر ${effectiveNameAr} مباشرة الآن:\n${shareUrl}`
      : `Browse live products and wholesale offers at ${effectiveNameEn}:\n${shareUrl}`
  )}`;

  const buttonLabel = effectiveSlug
    ? isAr
      ? "متجري الإلكتروني"
      : "My Live Store"
    : isAr
      ? "السوق التجاري"
      : "Marketplace";

  return (
    <div className="relative shrink-0" ref={wrapRef}>
      <button
        type="button"
        data-testid={testId}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => {
          if (!open && wrapRef.current && typeof window !== "undefined") {
            const rect = wrapRef.current.getBoundingClientRect();
            const popWidth = 288;
            if (isAr) {
              setPopAlign(rect.left + popWidth > window.innerWidth - 12 ? "right" : "left");
            } else {
              setPopAlign(rect.right - popWidth < 12 ? "left" : "right");
            }
          }
          setOpen((prev) => !prev);
        }}
        title={
          isAr
            ? "معاينة ومشاركة رابط المتجر الإلكتروني البانورامي"
            : "Preview & share live panoramic storefront"
        }
        className={`inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/45 bg-emerald-50/80 dark:bg-emerald-950/35 hover:bg-emerald-100/80 dark:hover:bg-emerald-900/45 text-emerald-800 dark:text-emerald-200 font-extrabold transition shrink-0 ${
          compact ? "px-2.5 py-1.5 text-[11px]" : "px-3 py-1.5 text-[11px]"
        }`}
      >
        <Store className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
        <span className={compact ? "hidden xl:inline" : ""}>{buttonLabel}</span>
      </button>

      {open && (
        <div
          role="menu"
          data-testid="live-store-launcher-popover"
          className={`absolute ${
            popAlign === "left" ? "left-0 origin-top-left" : "right-0 origin-top-right"
          } mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-2xl glass-drawer shadow-2xl border border-emerald-500/30 p-3 z-50 space-y-2.5`}
        >
          <div className="space-y-1 border-b border-slate-200/70 dark:border-slate-700/70 pb-2">
            <div className="flex items-center gap-1.5 text-xs font-black text-slate-900 dark:text-white">
              <Store className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="truncate">{buttonLabel}</span>
            </div>
            <div
              className="text-[10px] font-mono text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200/70 dark:border-emerald-800/50 rounded-lg px-2 py-1 truncate"
              dir="ltr"
            >
              {displayLabel}
            </div>
          </div>

          <a
            href={previewUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => setOpen(false)}
            data-testid="live-store-preview-link"
            className="w-full px-3 py-2 rounded-xl accent-bg text-xs font-black flex items-center justify-between gap-2 shadow-xs hover:opacity-95 transition"
          >
            <span>{isAr ? "معاينة المتجر الإلكتروني" : "Preview Live Store"}</span>
            <ExternalLink className="w-3.5 h-3.5 shrink-0" />
          </a>

          <button
            type="button"
            onClick={() => void handleCopy()}
            data-testid="live-store-copy-btn"
            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-900/70 hover:border-emerald-500 text-xs font-bold text-slate-800 dark:text-slate-100 flex items-center justify-between gap-2 transition"
          >
            <span>
              {copied
                ? isAr
                  ? "تم نسخ الرابط بنجاح!"
                  : "Link copied!"
                : isAr
                  ? "نسخ رابط المتجر"
                  : "Copy Store Link"}
            </span>
            {copied ? (
              <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            ) : (
              <Copy className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            )}
          </button>

          <a
            href={whatsappShareUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => setOpen(false)}
            data-testid="live-store-whatsapp-share-btn"
            className="w-full px-3 py-2 rounded-xl bg-[#25D366] hover:bg-[#1fb858] text-slate-950 text-xs font-black flex items-center justify-between gap-2 shadow-xs transition"
          >
            <span>{isAr ? "مشاركة عبر واتساب" : "Share via WhatsApp"}</span>
            <MessageCircle className="w-3.5 h-3.5 shrink-0" />
          </a>
        </div>
      )}
    </div>
  );
}
