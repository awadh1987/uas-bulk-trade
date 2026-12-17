"use client";

import React, { useEffect, useState } from "react";
import { Download, Monitor, Smartphone } from "lucide-react";
import { Bdi } from "./landingUi";
import { SlideIn, Tilt3DCard } from "@/components/SlideMotion";

interface Pkg {
  platform?: string;
  exists?: boolean;
  fileName?: string;
  downloadUrl?: string;
  sizeFormatted?: string;
  sha256?: string | null;
}

/** Official Windows (.exe) and Android (.apk) installers served from /downloads/. */
export function LandingInstallerCards({ isAr }: { isAr: boolean }) {
  const [pkgs, setPkgs] = useState<Pkg[]>([]);
  const [version, setVersion] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/public/downloads", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { version?: string; packages?: Pkg[] } | null) => {
        if (!active || !d || !Array.isArray(d.packages)) return;
        setPkgs(d.packages);
        setVersion(d.version || "");
      })
      .catch(() => null);
    return () => {
      active = false;
    };
  }, []);

  const win = pkgs.find((p) => p.platform === "windows" && p.exists);
  const apk = pkgs.find((p) => p.platform === "android" && p.exists);
  if (!win && !apk) return null;

  const cards = [
    win && {
      key: "windows",
      pkg: win,
      icon: <Monitor className="w-6 h-6" aria-hidden="true" />,
      title: isAr ? "تطبيق ويندوز (.exe)" : "Windows installer (.exe)",
      text: isAr ? "نسخة مكتبية وشبكية للمكاتب والمخازن ونقاط البيع." : "Desktop & LAN edition for offices, warehouses and counters.",
      fallbackUrl: "/downloads/UAS-Setup-Win64.exe",
    },
    apk && {
      key: "android",
      pkg: apk,
      icon: <Smartphone className="w-6 h-6" aria-hidden="true" />,
      title: isAr ? "تطبيق أندرويد (.apk)" : "Android app (.apk)",
      text: isAr ? "للعمل الميداني ومتابعة المبيعات والمخزون من الجوال." : "Field sales and stock follow-up from your phone.",
      fallbackUrl: "/downloads/UAS-Mobile-Release-trading-ye.apk",
    },
  ].filter(Boolean) as Array<{
    key: string;
    pkg: Pkg;
    icon: React.ReactNode;
    title: string;
    text: string;
    fallbackUrl: string;
  }>;

  return (
    <section
      data-testid="landing-installers-section"
      dir={isAr ? "rtl" : "ltr"}
      aria-label={isAr ? "تطبيقات التثبيت الرسمية" : "Official installers"}
      className="max-w-7xl mx-auto px-4 sm:px-8 py-8 space-y-4"
    >
      <SlideIn direction="curtain-side">
        <h2 className="text-lg sm:text-xl font-black text-slate-900 dark:text-white">
          {isAr ? "التطبيقات الرسمية" : "Official apps"}
          {version && (
            <span className="ms-2 text-xs font-bold text-slate-500">
              v<Bdi>{version}</Bdi>
            </span>
          )}
        </h2>
      </SlideIn>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {cards.map((c, idx) => {
          const url = c.pkg.downloadUrl || c.fallbackUrl;
          return (
            <SlideIn key={c.key} direction={idx % 2 === 0 ? "flip-3d-y" : "flip-3d-x"} delayMs={idx * 100} className="h-full">
              <Tilt3DCard maxTiltDeg={4.5} className="h-full">
                <a
                  href={url}
                  download={c.pkg.fileName || undefined}
                  data-testid={`installer-card-${c.key}`}
                  aria-label={`${c.title} — ${isAr ? "تنزيل" : "Download"}`}
                  className="card-surface rounded-2xl p-5 border border-slate-200 dark:border-slate-700 hover:border-emerald-600 transition flex items-center gap-4 min-h-11 h-full"
                >
                  <span className="w-12 h-12 rounded-xl bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0">
                    {c.icon}
                  </span>
                  <span className="min-w-0 flex-1 space-y-0.5">
                    <span className="block font-black text-sm text-slate-900 dark:text-white">{c.title}</span>
                    <span className="block text-xs text-slate-600 dark:text-slate-300">{c.text}</span>
                    <span className="block text-[11px] text-slate-500">
                      <Bdi mono>{c.pkg.fileName}</Bdi>
                      {c.pkg.sizeFormatted ? <> • <Bdi>{c.pkg.sizeFormatted}</Bdi></> : null}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 text-white px-3 py-2 text-xs font-black shrink-0">
                    <Download className="w-4 h-4" aria-hidden="true" />
                    {isAr ? "تنزيل" : "Download"}
                  </span>
                </a>
              </Tilt3DCard>
            </SlideIn>
          );
        })}
      </div>
    </section>
  );
}
