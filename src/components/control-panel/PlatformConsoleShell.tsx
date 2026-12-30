"use client";

import React, { useEffect, useId, useState, useSyncExternalStore } from "react";
import {
  Banknote,
  Building2,
  ClipboardCheck,
  DatabaseBackup,
  Globe,
  History,
  KeyRound,
  LayoutDashboard,
  LayoutTemplate,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  ShieldCheck,
  SlidersHorizontal,
  UserCog,
  Users,
} from "lucide-react";
import { safeFetchJson } from "@/lib/apiClient";
import { ThemeSwitcherControl } from "@/components/ThemeSwitcherControl";
import { PlatformControlPanel } from "@/components/PlatformControlPanel";
import { PlatformBillingPanel } from "@/components/PlatformBillingPanel";
import { UsersSessionsSection } from "@/components/control-panel/UsersSessionsSection";
import { BackupsSection } from "@/components/control-panel/BackupsSection";
import { ProfileSecuritySection } from "@/components/control-panel/ProfileSecuritySection";
import { CmsMasterSettingsSection } from "@/components/control-panel/CmsMasterSettingsSection";
import { consoleBtnGhost, consoleCard, type ConsoleSection } from "@/components/control-panel/consoleUi";
import { applyThemeToDocument, readStoredThemePreset, THEME_STORAGE_KEY } from "@/lib/themeEngine";
import type { ThemeName } from "@/types/uas";

interface NavItem {
  id: ConsoleSection;
  icon: React.ReactNode;
  labelAr: string;
  labelEn: string;
}

const NAV: NavItem[] = [
  { id: "overview", icon: <LayoutDashboard className="w-4 h-4" aria-hidden="true" />, labelAr: "نظرة عامة", labelEn: "Overview" },
  { id: "workspaces", icon: <Building2 className="w-4 h-4" aria-hidden="true" />, labelAr: "المنشآت المسجلة", labelEn: "Registered workspaces" },
  { id: "governance", icon: <ClipboardCheck className="w-4 h-4" aria-hidden="true" />, labelAr: "الحوكمة وطابور الاعتماد", labelEn: "Governance & approvals" },
  { id: "users", icon: <Users className="w-4 h-4" aria-hidden="true" />, labelAr: "المستخدمون والجلسات", labelEn: "Users & sessions" },
  { id: "billing", icon: <Banknote className="w-4 h-4" aria-hidden="true" />, labelAr: "الفوترة والأسعار والعملات", labelEn: "Billing, pricing & currencies" },
  { id: "master-settings", icon: <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />, labelAr: "الإعدادات الرئيسية للمنصة", labelEn: "Master Settings" },
  { id: "landing-cms", icon: <LayoutTemplate className="w-4 h-4" aria-hidden="true" />, labelAr: "استوديو الواجهة والسياسات", labelEn: "Landing CMS Studio" },
  { id: "generator", icon: <KeyRound className="w-4 h-4" aria-hidden="true" />, labelAr: "مولد التراخيص", labelEn: "License generator" },
  { id: "license", icon: <ShieldCheck className="w-4 h-4" aria-hidden="true" />, labelAr: "حالة وتفعيل الترخيص", labelEn: "License status" },
  { id: "backups", icon: <DatabaseBackup className="w-4 h-4" aria-hidden="true" />, labelAr: "النسخ الاحتياطي والاستعادة", labelEn: "Backups & recovery" },
  { id: "audit", icon: <History className="w-4 h-4" aria-hidden="true" />, labelAr: "سجل التدقيق", labelEn: "Audit logs" },
  { id: "profile", icon: <UserCog className="w-4 h-4" aria-hidden="true" />, labelAr: "ملفي الشخصي والأمان", labelEn: "My profile & security" },
];

interface TenantKpi {
  effectiveStatus?: string;
  deviceCount?: number;
}
interface BillingKpi {
  pendingApprovals: number;
  paidOrders: number;
  overrideOrders: number;
  revenueByCurrency: Record<"YER" | "USD" | "SAR", number>;
  revenueUsdEquivalent: number;
}

function fmt(n: number, c: "YER" | "USD" | "SAR"): string {
  return new Intl.NumberFormat("en-US", { minimumFractionDigits: c === "YER" ? 0 : 2, maximumFractionDigits: c === "YER" ? 0 : 2 }).format(n);
}

const consoleNoopSubscribe = () => () => {};
const getHydratedClientSnapshot = () => true;
const getHydratedServerSnapshot = () => false;
const getClientConsoleThemeSnapshot = (): ThemeName => readStoredThemePreset();
const getServerConsoleThemeSnapshot = (): ThemeName => "emerald";

/** Platform super-admin console: collapsible sidebar, top bar, KPI cards and dedicated sections. */
export function PlatformConsoleShell({
  lang,
  onLangChangeAction,
  actorEmail,
  onSignOutAction,
  onToastAction,
}: {
  lang: "ar" | "en";
  onLangChangeAction: (lang: "ar" | "en") => void;
  actorEmail: string;
  onSignOutAction: () => void;
  onToastAction: (msg: string) => void;
}) {
  const uid = useId();
  const isAr = lang === "ar";
  const [section, setSection] = useState<ConsoleSection>("overview");
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const isHydrated = useSyncExternalStore(
    consoleNoopSubscribe,
    getHydratedClientSnapshot,
    getHydratedServerSnapshot
  );
  const storedTheme = useSyncExternalStore(
    consoleNoopSubscribe,
    getClientConsoleThemeSnapshot,
    getServerConsoleThemeSnapshot
  );
  const [themeOverride, setTheme] = useState<ThemeName | null>(null);
  const theme: ThemeName = themeOverride ?? storedTheme;
  const [tenants, setTenants] = useState<TenantKpi[] | null>(null);
  const [billing, setBilling] = useState<BillingKpi | null>(null);

  useEffect(() => {
    if (!isHydrated) return;
    applyThemeToDocument(theme, null, THEME_STORAGE_KEY);
  }, [isHydrated, theme]);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      safeFetchJson<{ tenants?: TenantKpi[] }>("/api/control-panel/tenants", { cache: "no-store", credentials: "include" }),
      safeFetchJson<{ billing?: BillingKpi }>("/api/control-panel/overview", { cache: "no-store", credentials: "include" }),
    ]).then(([t, o]) => {
      if (cancelled) return;
      if (t.ok && t.data?.tenants) setTenants(t.data.tenants);
      if (o.ok && o.data?.billing) setBilling(o.data.billing);
    });
    return () => {
      cancelled = true;
    };
  }, [section]);

  const activeTenants = tenants ? tenants.filter((t) => t.effectiveStatus === "active").length : null;
  const devices = tenants ? tenants.reduce((a, t) => a + (t.deviceCount || 0), 0) : null;
  const pending = billing?.pendingApprovals ?? null;

  function go(id: ConsoleSection) {
    setSection(id);
    setMobileOpen(false);
  }

  const sidebarVisible = mobileOpen ? "flex" : "hidden lg:flex";
  const sidebarWidth = collapsed ? "lg:w-16" : "lg:w-64";

  const kpi = (label: string, value: React.ReactNode, sub?: React.ReactNode, testId?: string) => (
    <div className={consoleCard} data-testid={testId}>
      <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">{label}</div>
      <div className="text-xl font-black mt-1 tabular-nums">{value}</div>
      {sub && <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-1">{sub}</div>}
    </div>
  );

  return (
    <div dir={isAr ? "rtl" : "ltr"} className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100" data-testid="platform-console-shell">
      <aside
        id={`${uid}-sidebar`}
        aria-label={isAr ? "تنقل لوحة المنصة" : "Platform navigation"}
        className={`${sidebarVisible} ${sidebarWidth} fixed lg:sticky top-0 z-40 h-screen w-64 shrink-0 flex-col border-e border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900`}
      >
        <div className="flex items-center gap-2.5 px-3 py-3 border-b border-slate-200 dark:border-slate-800">
          <span className="w-9 h-9 rounded-xl bg-emerald-700 text-white flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5" aria-hidden="true" />
          </span>
          {!collapsed && (
            <span className="font-black text-sm leading-tight">
              {isAr ? "منصة التداول" : "Trading platform"}
              <span className="block text-[11px] font-bold text-slate-600 dark:text-slate-300">{isAr ? "إدارة المنصة" : "Platform admin"}</span>
            </span>
          )}
        </div>
        <nav className="flex-1 overflow-y-auto p-2 space-y-1" aria-label={isAr ? "الأقسام" : "Sections"}>
          {NAV.map((item) => {
            const active = section === item.id;
            const label = isAr ? item.labelAr : item.labelEn;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => go(item.id)}
                aria-current={active ? "page" : undefined}
                aria-label={label}
                title={label}
                data-testid={`console-nav-${item.id}`}
                className={`w-full min-h-10 rounded-xl px-3 py-2 text-xs font-bold flex items-center gap-2.5 text-start ${active
                    ? "bg-emerald-700 text-white"
                    : "text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
                  }`}
              >
                {item.icon}
                {!collapsed && <span className="flex-1 truncate">{label}</span>}
                {item.id === "governance" && pending ? (
                  <span className="rounded-full bg-amber-500 text-slate-900 text-[10px] font-black px-1.5 py-0.5 tabular-nums" aria-label={`${pending} ${isAr ? "بانتظار الاعتماد" : "pending"}`}>
                    {pending}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>
      </aside>
      {mobileOpen && (
        <button
          type="button"
          aria-label={isAr ? "إغلاق القائمة" : "Close menu"}
          className="fixed inset-0 z-30 bg-slate-900/50 lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 border-b border-slate-300 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 backdrop-blur px-3 sm:px-5 py-2.5 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={`${consoleBtnGhost} lg:hidden`}
            aria-label={isAr ? "فتح القائمة" : "Open menu"}
            aria-expanded={mobileOpen}
            aria-controls={`${uid}-sidebar`}
            onClick={() => setMobileOpen((v) => !v)}
          >
            <Menu className="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`${consoleBtnGhost} hidden lg:inline-flex`}
            aria-label={collapsed ? (isAr ? "توسيع الشريط الجانبي" : "Expand sidebar") : isAr ? "طي الشريط الجانبي" : "Collapse sidebar"}
            aria-expanded={!collapsed}
            aria-controls={`${uid}-sidebar`}
            onClick={() => setCollapsed((v) => !v)}
          >
            {collapsed ? <PanelLeftOpen className="w-4 h-4" aria-hidden="true" /> : <PanelLeftClose className="w-4 h-4" aria-hidden="true" />}
          </button>
          <h1 className="font-black text-sm sm:text-base flex-1 min-w-0 truncate">
            {(() => {
              const n = NAV.find((x) => x.id === section);
              return n ? (isAr ? n.labelAr : n.labelEn) : "";
            })()}
            <bdi dir="ltr" className="ms-3 text-[11px] font-bold text-slate-600 dark:text-slate-300">{actorEmail}</bdi>
          </h1>
          <button type="button" className={consoleBtnGhost} onClick={() => go("generator")} aria-label={isAr ? "مولد التراخيص" : "License generator"} data-testid="console-quick-generator">
            <KeyRound className="w-4 h-4" aria-hidden="true" />
            <span className="hidden sm:inline">{isAr ? "مولد التراخيص" : "License generator"}</span>
          </button>
          <button type="button" className={consoleBtnGhost} onClick={() => onLangChangeAction(isAr ? "en" : "ar")} aria-label={isAr ? "Switch to English" : "التبديل إلى العربية"} data-testid="console-lang-toggle">
            <Globe className="w-4 h-4" aria-hidden="true" />
            <span>{isAr ? "EN" : "عربي"}</span>
          </button>
          <ThemeSwitcherControl
            theme={theme}
            lang={lang}
            compact
            testId="console-theme-switcher"
            onChangeTheme={(next) => {
              setTheme(next);
              applyThemeToDocument(next, null, THEME_STORAGE_KEY);
            }}
          />
          <button type="button" className={consoleBtnGhost} onClick={onSignOutAction} aria-label={isAr ? "تسجيل الخروج" : "Sign out"} data-testid="console-sign-out">
            <LogOut className="w-4 h-4" aria-hidden="true" />
            <span className="hidden sm:inline">{isAr ? "خروج" : "Sign out"}</span>
          </button>
        </header>

        <main className="flex-1 px-3 sm:px-6 py-5 space-y-5 max-w-7xl w-full mx-auto">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3" data-testid="console-kpis" aria-label={isAr ? "مؤشرات الأداء" : "Key metrics"}>
            {kpi(isAr ? "المنشآت النشطة" : "Active tenants", activeTenants ?? "…", tenants ? `${isAr ? "من" : "of"} ${tenants.length}` : undefined, "kpi-active-tenants")}
            {kpi(
              isAr ? "إيراد الاشتراكات (متعدد العملات)" : "Subscription revenue (multi-currency)",
              billing ? <bdi dir="ltr">≈ {fmt(billing.revenueUsdEquivalent, "USD")} USD</bdi> : "…",
              billing ? (
                <bdi dir="ltr">
                  USD {fmt(billing.revenueByCurrency.USD, "USD")} • SAR {fmt(billing.revenueByCurrency.SAR, "SAR")} • YER {fmt(billing.revenueByCurrency.YER, "YER")}
                </bdi>
              ) : undefined,
              "kpi-revenue"
            )}
            {kpi(isAr ? "الأجهزة المسجلة" : "Registered devices", devices ?? "…", undefined, "kpi-devices")}
            {kpi(
              isAr ? "بانتظار الاعتماد" : "Pending approvals",
              pending ?? "…",
              billing ? `${isAr ? "تجاوزات بدون دفع:" : "No-payment overrides:"} ${billing.overrideOrders}` : undefined,
              "kpi-pending"
            )}
          </div>

          {section === "overview" && (
            <section className="grid grid-cols-1 md:grid-cols-2 gap-4" data-testid="console-overview">
              <div className={`${consoleCard} space-y-2 text-xs`}>
                <h2 className="font-black text-sm">{isAr ? "إجراءات سريعة" : "Quick actions"}</h2>
                <div className="flex flex-wrap gap-2">
                  {(["governance", "workspaces", "billing", "master-settings", "landing-cms", "backups"] as ConsoleSection[]).map((id) => {
                    const n = NAV.find((x) => x.id === id)!;
                    return (
                      <button key={id} type="button" className={consoleBtnGhost} onClick={() => go(id)}>
                        {n.icon}
                        {isAr ? n.labelAr : n.labelEn}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className={`${consoleCard} space-y-1.5 text-xs`}>
                <h2 className="font-black text-sm">{isAr ? "ملخص الفوترة" : "Billing summary"}</h2>
                <div>{isAr ? "طلبات مدفوعة:" : "Paid orders:"} <bdi className="font-black">{billing?.paidOrders ?? "…"}</bdi></div>
                <div>{isAr ? "بانتظار اعتماد التحويل:" : "Awaiting transfer approval:"} <bdi className="font-black">{pending ?? "…"}</bdi></div>
                <div>{isAr ? "تجاوزات التسجيل بدون دفع:" : "No-payment registrations:"} <bdi className="font-black">{billing?.overrideOrders ?? "…"}</bdi></div>
              </div>
            </section>
          )}
          {section === "workspaces" && <PlatformControlPanel key="ws" embedded section="tenants" lang={lang} onToast={onToastAction} showStandaloneLinks={false} />}
          {section === "governance" && <PlatformBillingPanel isAr={isAr} parts={{ pricing: false, override: true, orders: true }} />}
          {section === "users" && <UsersSessionsSection isAr={isAr} onToast={onToastAction} />}
          {section === "billing" && <PlatformBillingPanel isAr={isAr} parts={{ pricing: true, override: false, orders: false }} />}
          {section === "master-settings" && <CmsMasterSettingsSection key="ms" mode="master-settings" lang={lang} onToastAction={onToastAction} />}
          {section === "landing-cms" && <CmsMasterSettingsSection key="lcms" mode="landing-cms" lang={lang} onToastAction={onToastAction} />}
          {section === "generator" && <PlatformControlPanel key="gen" embedded section="issue" lang={lang} onToast={onToastAction} showStandaloneLinks={false} />}
          {section === "license" && <PlatformControlPanel key="lic" embedded section="license" lang={lang} onToast={onToastAction} showStandaloneLinks={false} />}
          {section === "backups" && <BackupsSection isAr={isAr} onToast={onToastAction} />}
          {section === "audit" && <PlatformControlPanel key="aud" embedded section="audit" lang={lang} onToast={onToastAction} showStandaloneLinks={false} />}
          {section === "profile" && <ProfileSecuritySection isAr={isAr} onToast={onToastAction} onLangChange={onLangChangeAction} />}
        </main>
      </div>
    </div>
  );
}
